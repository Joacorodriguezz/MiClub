import { createHash } from 'node:crypto';
import type { RequestHandler } from 'express';
import { createLocalJWKSet, errors as joseErrors, type JSONWebKeySet, type JWTVerifyGetKey } from 'jose';
import { Pool } from 'pg';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { toNodeHandler } from 'better-auth/node';
import { admin, jwt } from 'better-auth/plugins';
import type { AuthEnv } from '../../config/auth';
import { isProductionLike } from '../../config/environment';
import { createOutboxMailer } from '../../infrastructure/email/outbox';
import { createUnavailableMailer, type Mailer } from '../../infrastructure/email/mailer';
import { log } from '../../infrastructure/logging/logger';
import type { IdentityPort } from '../../shared/types/identity';
import { CLIENT_IP_HEADER, stampClientIp } from './clientIp';
import { AUTH_BASE_PATH, JWT_AUDIENCE, JWT_LIFETIME } from './identityConstants';
import { PASSWORD_MAX, PASSWORD_MIN, passwordProblem } from './password';

export { AUTH_BASE_PATH, JWT_AUDIENCE, JWT_LIFETIME };

interface Limit { window: number; max: number }
/** Tope que no corta: pasado `max`, cada intento espera su turno (`spacingMs` entre uno y otro, hasta `maxWaitMs`). */
interface SoftLimit extends Limit { spacingMs: number; maxWaitMs: number }

/**
 * Nadie puede dejar afuera a otra persona usando su mail. Por eso:
 * - Solo cuentan las FALLAS de ingreso: un ingreso correcto no suma.
 * - El tope que bloquea (429) es por cuenta + IP: quien se equivoca (o ataca) se bloquea a sí
 *   mismo; la dueña del mail, desde su IP, no se entera.
 * - El tope por IP (todas las cuentas) frena a quien prueba una clave en muchas cuentas.
 * - El tope por cuenta (todas las IP) es alto y NO bloquea: demora cada intento. Con ese
 *   tope, la fuerza bruta repartida entre muchas IP se vuelve lenta sin que la dueña quede afuera.
 * La cuenta de cuánto cuesta atacar está en el README del módulo.
 */
export interface IdentityLimits {
  /** Cualquier pedido a `/api/auth/*` por IP: tope general contra inundación (cuenta aciertos también). */
  requestsPerIp: Limit;
  signInPerAccountAndIp: Limit;
  signInPerIp: Limit;
  signInPerAccount: SoftLimit;
  /** Pedidos de recuperación de una cuenta desde una misma IP (bloquea solo a esa IP). */
  resetPerAccountAndIp: Limit;
  /** Mails de recuperación por cuenta: pasado el tope sale a lo sumo uno por minuto, no cero. */
  resetPerAccount: Limit;
  resetPerIp: Limit;
}

export const DEFAULT_LIMITS: IdentityLimits = {
  requestsPerIp: { window: 60, max: 120 },
  signInPerAccountAndIp: { window: 600, max: 10 },
  signInPerIp: { window: 600, max: 40 },
  signInPerAccount: { window: 3600, max: 100, spacingMs: 3000, maxWaitMs: 15_000 },
  resetPerAccountAndIp: { window: 3600, max: 5 },
  resetPerAccount: { window: 3600, max: 20 },
  resetPerIp: { window: 60, max: 5 },
};

export interface Identity extends IdentityPort {
  /** Monta en `/api/auth/*`: antes de `express.json()`, la librería lee el body por su cuenta. */
  handler: RequestHandler;
  keys: JWTVerifyGetKey;
  sessionAlive(sessionId: string): Promise<boolean>;
  /**
   * Borra los contadores de intentos (y los del límite general) cuya ventana ya venció: sin esto la tabla
   * crece con cada IP y cada mail que alguna vez falló. Devuelve cuántos contadores borró.
   */
  purgeAttempts(): Promise<number>;
  /** Corre `purgeAttempts` ahora y cada `everyMs` (10 minutos por defecto). `close()` lo detiene. */
  startCleanup(everyMs?: number): void;
  /** Solo tests y el seed. */
  api: ReturnType<typeof betterAuth>['api'];
  pool: Pool;
  close(): Promise<void>;
}

export interface IdentityOptions {
  env: AuthEnv;
  limits?: Partial<IdentityLimits>;
  /** Cookie de sesión con `Secure`. Por defecto sí, salvo en `development` y `test`. */
  secureCookies?: boolean;
  /** Tests: otro transporte de mail. Por defecto, el de `env.mailTransport`: sin él, no salen mails. */
  mailer?: (pool: Pool) => Mailer;
}

const sha = (value: string) => createHash('sha256').update(value).digest('hex');

/**
 * Better Auth con las tablas en el esquema `auth` (conexión `pg` propia del rol
 * `miclub_auth`), ids UUID, registro público cerrado, ES256 con JWKS propio y JWT de
 * 5 minutos. Ver el ADR 0002.
 */
export function createIdentity({ env, limits: overrides, mailer: makeMailer, secureCookies }: IdentityOptions): Identity {
  const limits = { ...DEFAULT_LIMITS, ...overrides };
  const pool = new Pool({ connectionString: env.databaseUrl, options: '-c search_path=auth', max: 10 });
  // El outbox solo con MAIL_TRANSPORT=outbox explícito: nunca por falta de configuración.
  const mailer = makeMailer ? makeMailer(pool) : env.mailTransport === 'outbox' ? createOutboxMailer(pool) : createUnavailableMailer();
  if (!mailer.available) log({ level: 'warn', msg: 'Mails desactivados: falta MAIL_TRANSPORT=outbox (solo desarrollo). No salen recuperaciones ni invitaciones.' });

  const hit = async (key: string, windowSeconds: number, max: number): Promise<boolean> => {
    const { rows } = await pool.query<{ ok: boolean }>('SELECT auth.hit_attempt($1, $2, $3) AS ok', [key, windowSeconds, max]);
    return rows[0]?.ok === true;
  };
  /** Devuelve un intento que no fue una falla (un ingreso correcto no suma). */
  const refund = async (key: string, windowSeconds: number): Promise<void> => {
    await pool.query(
      `UPDATE auth.attempt_counter SET count = GREATEST(count - 1, 0)
       WHERE key = $1 AND window_start > now() - make_interval(secs => $2)`,
      [key, windowSeconds],
    );
  };
  const tooMany = () => new APIError('TOO_MANY_REQUESTS', { message: 'Demasiados intentos. Esperá unos minutos y probá de nuevo.' });

  // Turnos del tope por cuenta (en memoria de esta réplica): demora, nunca corta.
  // Un contador vencido no cuenta para nada: se guarda el doble de la ventana más larga y se borra el resto.
  const retentionSeconds = 2 * Math.max(
    limits.signInPerAccountAndIp.window, limits.signInPerIp.window, limits.signInPerAccount.window,
    limits.resetPerAccountAndIp.window, limits.resetPerAccount.window, limits.resetPerIp.window, limits.requestsPerIp.window, 600,
    // Las invitaciones y el resto de los usos de `hit` (ventanas de hasta una hora).
    3600,
  );
  const purgeAttempts = async (): Promise<number> => {
    const attempts = await pool.query(
      'DELETE FROM auth.attempt_counter WHERE window_start < now() - make_interval(secs => $1)', [retentionSeconds],
    );
    await pool.query('DELETE FROM auth."rateLimit" WHERE "lastRequest" < $1', [Date.now() - retentionSeconds * 1000]);
    return attempts.rowCount ?? 0;
  };
  let cleanupTimer: NodeJS.Timeout | null = null;
  const startCleanup = (everyMs = 600_000): void => {
    if (cleanupTimer) return;
    const run = () => void purgeAttempts().catch(() => log({ level: 'error', msg: 'No se pudo limpiar los contadores de intentos' }));
    run();
    // `unref`: la limpieza no mantiene vivo el proceso.
    cleanupTimer = setInterval(run, everyMs);
    cleanupTimer.unref();
  };

  const turns = new Map<string, number>();
  const takeTurn = (key: string, { spacingMs, maxWaitMs }: SoftLimit): number => {
    const now = Date.now();
    if (turns.size > 5000) for (const [k, at] of turns) if (at < now) turns.delete(k);
    const slot = Math.max(turns.get(key) ?? 0, now) + spacingMs;
    // Cola llena: espera el máximo y no reserva más lugar (no crece sin límite, y no se rechaza a nadie).
    if (slot - now > maxWaitMs) return maxWaitMs;
    turns.set(key, slot);
    return slot - now;
  };
  const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  /** Cada intento de ingreso se cuenta de antemano (atómico) y se devuelve si no fue una falla. */
  const signInCounters = (email: string, ip: string) => [
    { key: `fail:ai:${sha(`${email}|${ip}`)}`, ...limits.signInPerAccountAndIp, strict: true },
    { key: `fail:ip:${sha(ip)}`, ...limits.signInPerIp, strict: true },
    { key: `fail:acct:${sha(email)}`, window: limits.signInPerAccount.window, max: limits.signInPerAccount.max, strict: false },
  ];
  const emailOf = (body: Record<string, unknown>) => (typeof body.email === 'string' ? body.email.trim().toLowerCase() : '');
  const ipOf = (request?: Request) => request?.headers.get(CLIENT_IP_HEADER) ?? 'unknown';

  const auth = betterAuth({
    appName: 'MiClub',
    baseURL: env.baseUrl,
    basePath: AUTH_BASE_PATH,
    secret: env.secret,
    // Con `secrets` (rotación) cifra con el primero y descifra con todos; `secret` queda para lo guardado sin versión.
    ...(env.secrets ? { secrets: env.secrets } : {}),
    database: pool,
    telemetry: { enabled: false },
    trustedOrigins: env.trustedOrigins,
    advanced: {
      database: { generateId: 'uuid' },
      // La sesión es una cookie que el JavaScript de la página no puede leer (HttpOnly) y que no
      // viaja en pedidos entre sitios que cambian estado (Lax). El navegador y la API comparten
      // origen (proxy `/api`): no hay CORS con credenciales ni token en `localStorage`.
      useSecureCookies: secureCookies ?? isProductionLike(),
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax' },
      // La IP sale solo de la cabecera que escribe `stampClientIp` (según TRUST_PROXY).
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    session: { expiresIn: env.sessionHours * 3600, updateAge: 3600 },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: PASSWORD_MIN,
      maxPasswordLength: PASSWORD_MAX,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 3600,
      // Sin await: que el mail exista o no no puede notarse en el tiempo de la respuesta.
      sendResetPassword: async ({ user, token }) => {
        // Tope por cuenta (alto): pasado el tope no se corta, sale a lo sumo un mail por minuto.
        // Se decide acá, con la cuenta ya existente, y la respuesta del pedido no cambia.
        const account = sha(user.email.toLowerCase());
        const { window, max } = limits.resetPerAccount;
        if (!(await hit(`reset:acct:${account}`, window, max)) && !(await hit(`reset:slow:${account}`, 60, 1))) return;
        // El token va en el fragmento (#): no sale del navegador en ningún pedido ni queda en logs.
        const link = `${env.frontendUrl}/restablecer#${token}`;
        void mailer
          .send({
            kind: 'password-reset', to: user.email, link, expiresAt: new Date(Date.now() + 3600_000),
            subject: 'Elegí una contraseña nueva para MiClub',
            body: `Para elegir una contraseña nueva abrí este link (dura una hora y sirve una sola vez): ${link}`,
          })
          .catch(() => log({ level: 'error', msg: 'No se pudo guardar el mail de recuperación' }));
      },
    },
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: limits.requestsPerIp.window,
      max: limits.requestsPerIp.max,
      customRules: {
        // La librería limita el ingreso a 3 por 10 s por defecto y cuenta los aciertos: acá solo hay un tope general
        // contra inundación (los topes de fallas están en los hooks).
        '/sign-in/email': limits.requestsPerIp,
        '/request-password-reset': limits.resetPerIp,
        '/reset-password': { window: 60, max: 10 },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        if (ctx.path === '/sign-in/email') {
          const email = emailOf(body);
          if (email) {
            // Las claves salen del mail escrito, exista o no la cuenta: la respuesta es la misma.
            // El tope por cuenta va último y solo cuenta lo que pasó los estrictos: quien ya está
            // bloqueado no puede inflarlo (y así no demora a la dueña del mail).
            let slowDown = false;
            for (const counter of signInCounters(email, ipOf(ctx.request))) {
              if (await hit(counter.key, counter.window, counter.max)) continue;
              if (counter.strict) throw tooMany();
              slowDown = true;
            }
            if (slowDown) await pause(takeTurn(`acct:${sha(email)}`, limits.signInPerAccount));
          }
        }
        if (ctx.path === '/request-password-reset') {
          const email = emailOf(body);
          const { window, max } = limits.resetPerAccountAndIp;
          if (email && !(await hit(`reset:ai:${sha(`${email}|${ipOf(ctx.request)}`)}`, window, max))) throw tooMany();
        }
        if (ctx.path === '/reset-password' || ctx.path === '/change-password') {
          const problem = passwordProblem(body.newPassword);
          if (problem) throw new APIError('BAD_REQUEST', { message: problem });
        }
        // Cambiar la contraseña corta las demás sesiones: quien dejó una abierta (o se la robaron) no sigue adentro.
        if (ctx.path === '/change-password') {
          return { context: { ...ctx, body: { ...body, revokeOtherSessions: true } } };
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== '/sign-in/email') return;
        const returned = ctx.context.returned;
        const email = emailOf((ctx.body ?? {}) as Record<string, unknown>);
        // Solo cuentan las fallas de credenciales. Todo lo demás (ingreso correcto, pedido mal formado) devuelve el intento.
        const failed = returned instanceof APIError && (returned.statusCode === 401 || returned.statusCode === 403);
        if (email && !failed) {
          for (const counter of signInCounters(email, ipOf(ctx.request))) await refund(counter.key, counter.window);
        }
        // El token de sesión va solo en la cookie HttpOnly: no se repite en el body, donde el JavaScript de la página lo leería.
        if (returned && typeof returned === 'object' && !(returned instanceof Error) && 'token' in returned) {
          return ctx.json({ ...(returned as object), token: null });
        }
      }),
    },
    plugins: [
      admin(),
      jwt({
        jwks: { keyPairConfig: { alg: 'ES256' } },
        jwt: {
          issuer: `${env.baseUrl}${AUTH_BASE_PATH}`,
          audience: JWT_AUDIENCE,
          expirationTime: JWT_LIFETIME,
          // `sid` deja cortar el JWT cuando la sesión se cierra (ver `sessionAlive`).
          definePayload: ({ user, session }) => ({ email: user.email, sid: session.id }),
        },
      }),
    ],
  });

  const nodeHandler = toNodeHandler(auth);
  const handler: RequestHandler = (req, res, next) => {
    // Rutas de administración de la librería: no se usan y no se exponen.
    if (req.path.startsWith(`${AUTH_BASE_PATH}/admin`)) {
      res.status(404).json({ error: 'Not Found' });
      return;
    }
    stampClientIp(req, res, () => void nodeHandler(req, res).catch(next));
  };

  // JWKS local: la API valida sus propios tokens sin pedirle las claves a su URL pública.
  let keySet: JWTVerifyGetKey | null = null;
  let loadedAt = 0;
  const refreshKeys = async () => {
    keySet = createLocalJWKSet((await auth.api.getJwks()) as unknown as JSONWebKeySet);
    loadedAt = Date.now();
  };
  const keys: JWTVerifyGetKey = async (header, token) => {
    if (!keySet) await refreshKeys();
    try {
      return await keySet!(header, token);
    } catch (error) {
      // Una clave nueva (rotación): se vuelve a leer, pero no más de una vez cada 10 s.
      if (error instanceof joseErrors.JWKSNoMatchingKey && Date.now() - loadedAt > 10_000) {
        await refreshKeys();
        return keySet!(header, token);
      }
      throw error;
    }
  };

  return {
    handler,
    keys,
    api: auth.api,
    pool,
    mailer,
    hit,
    async sessionAlive(sessionId) {
      const { rows } = await pool.query(
        `SELECT 1 FROM auth.session s JOIN auth."user" u ON u.id = s."userId"
         WHERE s.id = $1 AND s."expiresAt" > now() AND u.banned IS NOT TRUE`,
        [sessionId],
      );
      return rows.length > 0;
    },
    async createUser({ email, password, name }) {
      const { user } = await auth.api.createUser({ body: { email: email.toLowerCase(), password, name, role: 'user' } });
      return { id: user.id };
    },
    async findUserIdByEmail(email) {
      const { rows } = await pool.query<{ id: string }>('SELECT id FROM auth."user" WHERE email = $1', [email.toLowerCase()]);
      return rows[0]?.id ?? null;
    },
    async readInvitationLink({ invitationId, organizationId, createdByUserId }) {
      const { rows } = await pool.query<{ link: string; expires_at: Date | null }>(
        `SELECT link, expires_at FROM email_outbox
         WHERE invitation_id = $1 AND organization_id = $2 AND created_by = $3 ORDER BY created_at DESC LIMIT 1`,
        [invitationId, organizationId, createdByUserId],
      );
      return rows[0] ? { link: rows[0].link, expiresAt: rows[0].expires_at } : null;
    },
    purgeAttempts,
    startCleanup,
    close: () => {
      if (cleanupTimer) clearInterval(cleanupTimer);
      cleanupTimer = null;
      return pool.end();
    },
  };
}
