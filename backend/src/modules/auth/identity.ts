import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import { createLocalJWKSet, errors as joseErrors, type JSONWebKeySet, type JWTVerifyGetKey } from 'jose';
import { Pool } from 'pg';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { toNodeHandler } from 'better-auth/node';
import { admin, jwt, twoFactor } from 'better-auth/plugins';
import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';
import type { AuthEnv } from '../../config/auth';
import { isProductionLike } from '../../config/environment';
import { readPoolSettings } from '../../infrastructure/database/pool';
import { createOutboxMailer } from '../../infrastructure/email/outbox';
import { createUnavailableMailer, type Mailer } from '../../infrastructure/email/mailer';
import { log } from '../../infrastructure/logging/logger';
import type { IdentityPort } from '../../shared/types/identity';
import { CLIENT_IP_HEADER, stampClientIp } from './clientIp';
import { AUTH_BASE_PATH, JWT_AUDIENCE, JWT_LIFETIME } from './identityConstants';
import { PASSWORD_MAX, PASSWORD_MIN, passwordProblem } from './password';
import { BUSY_RETRY_SECONDS, trackExhaustion, undoIfBusy, undoPending, watchConnections } from './poolExhaustion';
import { limitRequest, operationOf, secondsLeft, type Limit, type Rejection } from './requestLimit';
import { claimNotice, clearFailures, reserveAttempt, revertAttempt } from './secondFactorLock';
import { NOTICES_PER_DAY, noticesToday, sendSecurityNotice, type SecurityNotice } from './securityNotice';
import { twoFactorGuards } from './twoFactorGuards';
import { newDeviceId, sessionRules, type SecurityEvent } from './twoFactorSession';

export { AUTH_BASE_PATH, JWT_AUDIENCE, JWT_LIFETIME };

/** Tope que no corta: pasado `max`, cada intento espera su turno (`spacingMs` entre uno y otro, hasta `maxWaitMs`). */
interface SoftLimit extends Limit { spacingMs: number; maxWaitMs: number }

/**
 * Nadie puede dejar afuera a otra persona usando su mail. Por eso:
 * - Solo cuentan las FALLAS de ingreso: un ingreso correcto no suma.
 * - El tope que bloquea (429) es por cuenta + IP: quien se equivoca (o ataca) se bloquea a sí
 *   mismo; la dueña del mail, desde su IP, no se entera.
 * - El tope por IP (todas las cuentas) frena a quien prueba una clave en muchas cuentas. Detrás de un NAT
 *   (el wifi de la facultad) lo comparte mucha gente, así que NO cuenta las equivocaciones de quien ya ingresó
 *   bien desde esa IP o ese dispositivo, y pasado el tope no corta a una cuenta sin fallas propias: la pone en
 *   una cola de a un intento cada `signInPerIpOverflow.spacingMs`.
 * - Con la cola llena (hay un ataque a una cuenta, o una IP pasada de tope), el que no ingresó bien antes desde su IP
 *   o dispositivo recibe 429 enseguida: nadie espera de más ni hace crecer la cola. El que sí, entra sin esperar.
 * - El tope por cuenta (todas las IP) es alto y NO bloquea: demora cada intento. Con ese
 *   tope, la fuerza bruta repartida entre muchas IP se vuelve lenta sin que la dueña quede afuera.
 * La cuenta de cuánto cuesta atacar está en el README del módulo.
 */
export interface IdentityLimits {
  /** Pedidos a `/api/auth/*` por IP y ruta, con ventana fija: tope general contra inundación (cuenta aciertos también). */
  requestsPerIp: Limit;
  /** Lecturas y renovaciones de UNA sesión válida: no comparten cupo con el resto de la red. */
  requestsPerSession: Limit;
  /**
   * Pasado `requestsPerIp`, el ingreso de alguien ya conocido (dispositivo de esa cuenta, o cuenta que ya entró desde esa
   * IP) tiene su propio cupo por cuenta e IP: quien llene el tope de una red compartida no deja afuera a los demás.
   * Los rechazos de ingreso tardan `minResponseMs`, sean de una cuenta conocida o no.
   */
  signInOverCap: Limit & { minResponseMs: number };
  signInPerAccountAndIp: Limit;
  signInPerIp: Limit;
  signInPerAccount: SoftLimit;
  /** Cola de la IP que pasó `signInPerIp`: un intento cada `spacingMs`, y 429 si ya hay `maxWaitMs` de cola. */
  signInPerIpOverflow: { spacingMs: number; maxWaitMs: number };
  /** Pedidos esperando su turno en esta réplica (memoria y conexiones): pasado esto, 429 sin esperar. */
  signInMaxPending: number;
  /** Pedidos de recuperación de una cuenta desde una misma IP (bloquea solo a esa IP). */
  resetPerAccountAndIp: Limit;
  /** Mails de recuperación por cuenta: pasado el tope sale a lo sumo uno por minuto, no cero. */
  resetPerAccount: Limit;
  resetPerIp: Limit;
  /** Pedidos a `/api/auth/two-factor/*` por IP. Además, la librería corta cada desafío a los 5 códigos malos y
   * bloquea la cuenta 15 minutos a los 10 seguidos (solo llega acá quien ya puso bien la contraseña). */
  twoFactorPerIp: Limit;
}

export const DEFAULT_LIMITS: IdentityLimits = {
  requestsPerIp: { window: 60, max: 120 },
  requestsPerSession: { window: 60, max: 120 },
  signInOverCap: { window: 60, max: 10, minResponseMs: 1000 },
  signInPerAccountAndIp: { window: 600, max: 10 },
  signInPerIp: { window: 600, max: 100 },
  signInPerAccount: { window: 3600, max: 100, spacingMs: 3000, maxWaitMs: 15_000 },
  signInPerIpOverflow: { spacingMs: 10_000, maxWaitMs: 20_000 },
  signInMaxPending: 500,
  resetPerAccountAndIp: { window: 3600, max: 5 },
  resetPerAccount: { window: 3600, max: 20 },
  resetPerIp: { window: 60, max: 5 },
  twoFactorPerIp: { window: 60, max: 30 },
};

/** Cuánto dura un dispositivo marcado como de confianza para el segundo paso (se renueva al usarlo). */
const TRUSTED_SECOND_FACTOR_SECONDS = 30 * 24 * 3600;

/** `AUTH_SIGNIN_PER_IP_MAX`: fallas por IP en 10 minutos (por defecto 100). Subirla abre la puerta a probar más cuentas por IP. */
export function readLimitOverrides(env: NodeJS.ProcessEnv = process.env): Partial<IdentityLimits> {
  const max = Number(env.AUTH_SIGNIN_PER_IP_MAX);
  return Number.isInteger(max) && max > 0 ? { signInPerIp: { ...DEFAULT_LIMITS.signInPerIp, max } } : {};
}

/** Cookie con un identificador al azar del navegador: se guarda solo su hash, junto a la cuenta que ingresó bien con él. */
const DEVICE_COOKIE = 'miclub_device';
/** Cuántos dispositivos y cuántas IP de confianza se recuerdan por cuenta (los más recientes). */
const TRUSTED_PER_ACCOUNT = 20;
const DEVICE_MAX_AGE_SECONDS = 180 * 24 * 3600;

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
  /**
   * Rotación del secreto: vuelve a cifrar con la versión vigente los secretos TOTP y los códigos de
   * recuperación guardados, repitiendo hasta que no quede ninguno viejo. `pending` son las cuentas que
   * siguen con el secreto viejo: si no es 0, NO retirar ese secreto. Ver el README del módulo.
   */
  reencryptTwoFactor(): Promise<{ changed: number; pending: number }>;
  /** Avisa por mail a la dueña de la cuenta un cambio de su segundo factor. Nunca falla. */
  notifySecurity(userId: string, notice: SecurityNotice): Promise<void>;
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

/** Cambios del segundo factor que se avisan por mail. */
const NOTICE_OF: Partial<Record<SecurityEvent, SecurityNotice>> = {
  'two_factor.enabled': 'enabled',
  'two_factor.disabled': 'disabled',
  'two_factor.backup_codes_regenerated': 'codes',
};

const sha = (value: string) => createHash('sha256').update(value).digest('hex');

function cookieOf(request: Request, name: string): string | null {
  const found = request.headers.get('cookie')?.split(';').map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
  if (!found) return null;
  try {
    return decodeURIComponent(found.slice(name.length + 1));
  } catch {
    return null;
  }
}

/**
 * Better Auth con las tablas en el esquema `auth` (conexión `pg` propia del rol
 * `miclub_auth`), ids UUID, registro público cerrado, ES256 con JWKS propio y JWT de
 * 5 minutos. Ver el ADR 0002.
 */
export function createIdentity({ env, limits: overrides, mailer: makeMailer, secureCookies }: IdentityOptions): Identity {
  const limits = { ...DEFAULT_LIMITS, ...overrides };
  const settings = readPoolSettings();
  const pool = new Pool({
    connectionString: env.databaseUrl, options: '-c search_path=auth', max: settings.authMax,
    // Sin esto el driver espera una conexión libre para siempre.
    connectionTimeoutMillis: settings.connectionTimeoutMs, idleTimeoutMillis: settings.idleTimeoutMs,
  });
  watchConnections(pool);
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
  const tooMany = (retryAfter: number) => new APIError(
    'TOO_MANY_REQUESTS',
    { message: 'Demasiados intentos. Esperá unos minutos y probá de nuevo.' },
    { 'Retry-After': String(retryAfter) },
  );
  const tooManyFor = async (key: string, windowSeconds: number) => tooMany(await secondsLeft(pool, key, windowSeconds));

  // Turnos del tope por cuenta (en memoria de esta réplica): demora, nunca corta.
  // Un contador vencido no cuenta para nada: se guarda el doble de la ventana más larga y se borra el resto.
  const retentionSeconds = 2 * Math.max(
    limits.signInPerAccountAndIp.window, limits.signInPerIp.window, limits.signInPerAccount.window,
    limits.resetPerAccountAndIp.window, limits.resetPerAccount.window, limits.resetPerIp.window, limits.requestsPerIp.window,
    limits.requestsPerSession.window, 600,
    // Las invitaciones y el resto de los usos de `hit` (ventanas de hasta una hora).
    3600,
  );
  const purgeAttempts = async (): Promise<number> => {
    const attempts = await pool.query(
      'DELETE FROM auth.attempt_counter WHERE window_start < now() - make_interval(secs => $1)', [retentionSeconds],
    );
    await pool.query('DELETE FROM auth."rateLimit" WHERE "lastRequest" < $1', [Date.now() - retentionSeconds * 1000]);
    await pool.query("DELETE FROM auth.account_turn WHERE next_at < now() - interval '1 hour'");
    await pool.query("DELETE FROM auth.trusted_login WHERE last_ok < now() - interval '180 days'");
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

  /** Reserva un turno en la base (compartido entre réplicas): milisegundos a esperar, o -1 si la cola está llena. */
  const takeTurn = async (key: string, { spacingMs, maxWaitMs }: { spacingMs: number; maxWaitMs: number }): Promise<number> => {
    const { rows } = await pool.query<{ ms: number }>('SELECT auth.take_turn($1, $2, $3) AS ms', [key, spacingMs, maxWaitMs]);
    return rows[0]?.ms ?? -1;
  };
  /** Pedidos que esperan turno en esta réplica. Se reserva el lugar ANTES de ir a la base: si no, una ráfaga lo pasa de largo. */
  let pending = 0;
  const failuresOf = async (key: string, windowSeconds: number): Promise<number> => {
    const { rows } = await pool.query<{ count: number }>(
      'SELECT count FROM auth.attempt_counter WHERE key = $1 AND window_start > now() - make_interval(secs => $2)', [key, windowSeconds],
    );
    return rows[0]?.count ?? 0;
  };
  const trustedBefore = async (account: string, ipKey: string, device: string | null): Promise<boolean> => {
    const { rowCount } = await pool.query(
      `SELECT 1 FROM auth.trusted_login WHERE account_key = $1
         AND ((kind = 'ip' AND key_hash = $2) OR (kind = 'device' AND key_hash = $3)) LIMIT 1`,
      [account, ipKey, device ? sha(device) : '-'],
    );
    return (rowCount ?? 0) > 0;
  };
  const rememberLogin = async (account: string, ipKey: string, device: string): Promise<void> => {
    await pool.query(
      `INSERT INTO auth.trusted_login (account_key, kind, key_hash) VALUES ($1, 'ip', $2), ($1, 'device', $3)
       ON CONFLICT (account_key, kind, key_hash) DO UPDATE SET last_ok = now()`,
      [account, ipKey, sha(device)],
    );
    // Solo los últimos de cada cuenta: quien ingresa una y otra vez desde dispositivos nuevos no hace crecer la tabla.
    await pool.query(
      `DELETE FROM auth.trusted_login WHERE (account_key, kind, key_hash) IN (
         SELECT account_key, kind, key_hash FROM (
           SELECT account_key, kind, key_hash, row_number() OVER (PARTITION BY kind ORDER BY last_ok DESC) AS rn
           FROM auth.trusted_login WHERE account_key = $1) ranked
         WHERE rn > $2)`,
      [account, TRUSTED_PER_ACCOUNT],
    );
  };
  /** Los contadores que sumó el `before` de cada ingreso, para devolver los que no fueron falla. */
  const counted = new WeakMap<object, { key: string; window: number }[]>();
  /**
   * El identificador del dispositivo va firmado (HMAC con el secreto): solo vale uno que emitió el servidor. Si no, quien
   * pueda escribir cookies del sitio (otro subdominio) plantaría un valor que conoce, la víctima ingresaría con él y el
   * atacante lo usaría para saltarse el tope en la cuenta de ella.
   */
  const signDevice = (id: string) => `${id}.${createHmac('sha256', env.secret).update(`device:${id}`).digest('base64url')}`;
  const readDevice = (ctx: { getCookie?: (name: string) => string | null | undefined }): string | null => {
    const match = /^([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/.exec(ctx.getCookie?.(DEVICE_COOKIE) ?? '');
    if (!match) return null;
    const expected = Buffer.from(signDevice(match[1]!));
    const given = Buffer.from(match[0]);
    return given.length === expected.length && timingSafeEqual(given, expected) ? match[1]! : null;
  };
  const useSecure = secureCookies ?? isProductionLike();

  /**
   * Admite o rechaza un intento de ingreso, antes de mirar la contraseña. Las claves salen del mail escrito, exista
   * o no la cuenta (la respuesta es la misma). Orden: 1) cuenta+IP (estricto), 2) IP, que no cuenta a quien ya
   * ingresó bien desde ahí, 3) cuenta (alto). Quien está bloqueado por uno no infla los siguientes.
   */
  const admitSignIn = async (
    ctx: { context: object; request?: Request; getCookie?: (name: string) => string | null | undefined },
    email: string,
  ): Promise<void> => {
    const ip = ipOf(ctx.request);
    const account = sha(email);
    const ipKey = sha(ip);
    const hits: { key: string; window: number }[] = [];
    counted.set(ctx.context, hits);
    // Un intento que termina en 503 no se le dijo a nadie si acertó: no puede quedar contado como falla.
    undoIfBusy(async () => {
      for (const counter of hits.splice(0)) await refund(counter.key, counter.window);
    });
    const take = async (key: string, window: number, max: number) => {
      const ok = await hit(key, window, max);
      hits.push({ key, window });
      return ok;
    };

    const pairKey = `fail:ai:${sha(`${email}|${ip}`)}`;
    // Por la exención (tope general lleno) las fallas van a un contador aparte: a una cuenta inexistente no se le cuenta
    // nada ahí, así que si sumaran a los de siempre, el minuto siguiente delataría cuáles existen. El bloqueo que ya
    // hubiera se respeta.
    if (overCapSignIn.getStore()) {
      const { window, max } = limits.signInPerAccountAndIp;
      if ((await failuresOf(pairKey, window)) >= max) throw await tooManyFor(pairKey, window);
      const overKey = `fail:over:${sha(`${email}|${ip}`)}`;
      if (!(await take(overKey, window, max))) throw await tooManyFor(overKey, window);
      return;
    }
    if (!(await take(pairKey, limits.signInPerAccountAndIp.window, limits.signInPerAccountAndIp.max))) {
      throw await tooManyFor(pairKey, limits.signInPerAccountAndIp.window);
    }
    const trusted = await trustedBefore(account, ipKey, readDevice(ctx));
    const accountKey = `fail:acct:${account}`;
    const ownFailures = await failuresOf(accountKey, limits.signInPerAccount.window);

    let ipOver = false;
    if (!trusted) {
      ipOver = !(await take(`fail:ip:${ipKey}`, limits.signInPerIp.window, limits.signInPerIp.max));
      // IP pasada de tope: solo entra, por la cola, una cuenta que no tiene fallas propias (no se prueban cuentas ya atacadas).
      if (ipOver && ownFailures > 0) throw await tooManyFor(`fail:ip:${ipKey}`, limits.signInPerIp.window);
    }
    const accountOver = !(await hit(accountKey, limits.signInPerAccount.window, limits.signInPerAccount.max));
    hits.push({ key: accountKey, window: limits.signInPerAccount.window });
    if (trusted || (!ipOver && !accountOver)) return;

    // Cola de turnos en la base. Llena (o esta réplica ya espera demasiado): 429 sin esperar y sin dejar contadores de falla.
    const reject = async (): Promise<never> => {
      for (const counter of hits.filter((h) => h.key !== accountKey)) await refund(counter.key, counter.window);
      throw tooMany(60);
    };
    if (pending >= limits.signInMaxPending) return reject();
    pending++;
    try {
      const waits: number[] = [];
      if (accountOver) waits.push(await takeTurn(`acct:${account}`, limits.signInPerAccount));
      if (ipOver && !waits.includes(-1)) waits.push(await takeTurn(`ip:${ipKey}`, limits.signInPerIpOverflow));
      if (waits.includes(-1)) return await reject();
      await new Promise<void>((resolve) => setTimeout(resolve, Math.max(...waits)));
    } finally {
      pending--;
    }
  };
  const emailOf = (body: Record<string, unknown>) => (typeof body.email === 'string' ? body.email.trim().toLowerCase() : '');
  const ipOf = (request?: Request) => request?.headers.get(CLIENT_IP_HEADER) ?? 'unknown';

  const revokeTrustedDevices = async (userId: string): Promise<void> => {
    await pool.query("DELETE FROM auth.verification WHERE value = $1 AND identifier LIKE 'trust-device-%'", [userId]);
  };
  const notifySecurity = (userId: string, notice: SecurityNotice, lastToday = false) =>
    sendSecurityNotice({ pool, mailer, frontendUrl: env.frontendUrl }, userId, notice, lastToday);
  const audit = async (userId: string, event: SecurityEvent): Promise<void> => {
    // La acción ya ocurrió: si el registro falla se avisa, no se deshace.
    const id = await pool.query<{ id: string }>('INSERT INTO auth.security_event (user_id, event) VALUES ($1, $2) RETURNING id', [userId, event])
      .then(({ rows }) => rows[0]!.id)
      .catch(() => log({ level: 'error', msg: `No se pudo auditar ${event}` }));
    const notice = NOTICE_OF[event];
    if (!notice) return;
    // Sin poder contar, se avisa: peor es callarse un cambio.
    const place = id ? await noticesToday(pool, userId, id, Object.keys(NOTICE_OF)).catch(() => 1) : 1;
    if (place <= NOTICES_PER_DAY) await notifySecurity(userId, notice, place === NOTICES_PER_DAY);
  };
  const guards = twoFactorGuards({
    enrollment: env.twoFactorEnrollment,
    hit,
    refund,
    retryAfter: (key, windowSeconds) => secondsLeft(pool, key, windowSeconds),
    forget: async (key) => {
      await pool.query('DELETE FROM auth.attempt_counter WHERE key = $1', [key]);
    },
    failures: failuresOf,
    reserve: (userId) => reserveAttempt(pool, userId),
    clear: (userId) => clearFailures(pool, userId),
    revert: (userId, locked) => revertAttempt(pool, userId, locked),
    locked: async (userId) => {
      // Cada bloqueo queda en la auditoría; el mail, a lo sumo uno por día.
      await pool.query("INSERT INTO auth.security_event (user_id, event) VALUES ($1, 'two_factor.locked')", [userId])
        .catch(() => log({ level: 'error', msg: 'No se pudo auditar two_factor.locked' }));
      if (await claimNotice(pool, userId)) await notifySecurity(userId, 'locked');
    },
    ip: ipOf,
    undoIfBusy,
  });
  const rules = sessionRules({
    enrollment: env.twoFactorEnrollment,
    audit,
    revokeTrustedDevices,
    revokeOtherSessions: async (userId, keepSessionId) => {
      await pool.query('DELETE FROM auth.session WHERE "userId" = $1 AND id <> $2', [userId, keepSessionId]);
    },
    // Un ingreso completo (con segundo paso, si lo tiene) deja anotada la IP y el dispositivo: a quien ya entró desde ahí
    // no se lo deja afuera ni se le gasta el tope por IP cuando se equivoca. Se guarda el hash, no la IP.
    rememberLogin: async (context, email) => {
      const ctx = context as { request?: Request; getCookie(name: string): string | null; setCookie(name: string, value: string, options: object): void };
      const device = readDevice(ctx) ?? newDeviceId();
      await rememberLogin(sha(email), sha(ipOf(ctx.request)), device);
      ctx.setCookie(DEVICE_COOKIE, signDevice(device), {
        httpOnly: true, sameSite: 'lax', secure: useSecure, path: '/', maxAge: DEVICE_MAX_AGE_SECONDS,
      });
    },
  });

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
      // Con la contraseña nueva, ningún dispositivo saltea el segundo paso.
      onPasswordReset: async ({ user }) => revokeTrustedDevices(user.id),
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
    // El tope general es propio (`requestLimit.ts`): el de la librería no tiene una ventana real.
    rateLimit: { enabled: false },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        await guards.before(ctx);
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        if (ctx.path === '/sign-in/email') {
          const email = emailOf(body);
          if (email) await admitSignIn(ctx, email);
        }
        if (ctx.path === '/request-password-reset') {
          const email = emailOf(body);
          const { window, max } = limits.resetPerAccountAndIp;
          const key = `reset:ai:${sha(`${email}|${ipOf(ctx.request)}`)}`;
          if (email && !(await hit(key, window, max))) throw await tooManyFor(key, window);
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
        await guards.after(ctx);
        if (ctx.path !== '/sign-in/email') return;
        const returned = ctx.context.returned;
        const email = emailOf((ctx.body ?? {}) as Record<string, unknown>);
        // Solo cuentan las fallas de credenciales. Todo lo demás (ingreso correcto, pedido mal formado) devuelve el intento.
        const failed = returned instanceof APIError && (returned.statusCode === 401 || returned.statusCode === 403);
        if (email && !failed) {
          for (const counter of counted.get(ctx.context)?.splice(0) ?? []) await refund(counter.key, counter.window);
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
      // Segundo factor opcional, para cualquier cuenta: TOTP y códigos de recuperación, cifrados con el
      // secreto de la identidad. Sin códigos por mail o SMS.
      twoFactor({
        issuer: 'MiClub',
        backupCodeOptions: { storeBackupCodes: 'encrypted' },
        trustDeviceMaxAge: TRUSTED_SECOND_FACTOR_SECONDS,
        // Su bloqueo frena también el código de recuperación: se usa el propio (`secondFactorLock.ts`).
        accountLockout: { enabled: false },
      }),
      // Siempre al final: decide con el resultado del segundo paso.
      rules,
    ],
  });

  /** Ingresos sobre el tope en curso en esta réplica. */
  let held = 0;
  /** El ingreso en curso entró por la exención. */
  const overCapSignIn = new AsyncLocalStorage<true>();
  /** Los rechazos no vuelven antes de `deadline`, para que no se note por el tiempo si la cuenta es conocida. */
  const holdUntil = (deadline: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, deadline - performance.now())));
  /** ¿Este ingreso es de alguien conocido y le queda cupo propio? Los desconocidos no crean ningún contador. */
  const knownSignIn = async (request: Request): Promise<boolean> => {
    // Pasado el tope solo se lee un cuerpo chico: el de un ingreso.
    const length = Number(request.headers.get('content-length'));
    if (!(length > 0 && length <= 4096)) return false;
    const body = await request.clone().json().catch(() => null) as Record<string, unknown> | null;
    const email = emailOf(body ?? {});
    if (!email) return false;
    const ip = ipOf(request);
    const device = readDevice({ getCookie: (name) => cookieOf(request, name) });
    if (!(await trustedBefore(sha(email), sha(ip), device))) return false;
    const { window, max } = limits.signInOverCap;
    return hit(`rl:known:${sha(`${email}|${ip}`)}`, window, max);
  };
  /** El segundo paso de quien ya puso bien la contraseña: un desafío vigente, que solo emite el ingreso. */
  const pendingSecondStep = async (request: Request): Promise<boolean> => {
    const signed = cookieOf(request, 'better-auth.two_factor') ?? cookieOf(request, '__Secure-better-auth.two_factor');
    const challenge = signed?.slice(0, signed.lastIndexOf('.'));
    if (!challenge) return false;
    const { window, max } = limits.signInOverCap;
    const { rows } = await pool.query<{ ok: boolean }>(
      `SELECT auth.hit_attempt('rl:known2:' || value || ':' || $2, $3, $4) AS ok
       FROM auth.verification WHERE identifier = $1 AND "expiresAt" > now() LIMIT 1`,
      [challenge, sha(ipOf(request)), window, max],
    );
    return rows[0]?.ok === true;
  };
  /** Pasado el tope general: deja terminar el ingreso a quien ya es conocido. El resto recibe el 429. */
  const overCap = async (request: Request, rejected: Rejection): Promise<Response> => {
    const reject = () => Response.json(
      { code: 'RATE_LIMITED', message: rejected.message },
      { status: 429, headers: { 'Retry-After': String(rejected.retryAfter) } },
    );
    const operation = operationOf(new URL(request.url).pathname.slice(AUTH_BASE_PATH.length));
    if (operation === '/sign-in/email') {
      // Sin lugar para retener, se rechaza a todos antes de verificar: conocidos y desconocidos tardan lo mismo.
      if (held >= limits.signInMaxPending) return reject();
      held++;
      try {
        const deadline = performance.now() + limits.signInOverCap.minResponseMs;
        if (await knownSignIn(request)) {
          const response = await overCapSignIn.run(true, () => auth.handler(request));
          // Una clave mala se responde igual que una cuenta desconocida: el 401 delataría que la cuenta existe.
          if (response.ok) return response;
        }
        await holdUntil(deadline);
        return reject();
      } finally {
        held--;
      }
    }
    const secondStep = operation === '/two-factor/verify-totp' || operation === '/two-factor/verify-backup-code';
    return secondStep && await pendingSecondStep(request) ? auth.handler(request) : reject();
  };

  const busy = () => {
    undoPending();
    return Response.json(
      { code: 'SERVICE_BUSY', message: 'Hay muchos pedidos a la vez. Probá de nuevo en unos segundos.' },
      { status: 503, headers: { 'Retry-After': String(BUSY_RETRY_SECONDS) } },
    );
  };
  /** Tope general, después la librería. Sin conexión a la base es un 503 para reintentar: nunca 500, y nunca un 401. */
  const serve = (request: Request): Promise<Response> => trackExhaustion(async (exhausted) => {
    try {
      const rejected = await limitRequest(pool, limits, {
        url: new URL(request.url).pathname,
        cookies: request.headers.get('cookie') ?? undefined,
        ip: ipOf(request),
      });
      const response = rejected ? await overCap(request, rejected) : await auth.handler(request);
      return exhausted() && response.status >= 400 && response.status !== 429 ? busy() : response;
    } catch (error) {
      if (exhausted()) return busy();
      throw error;
    }
  });
  const nodeHandler = toNodeHandler(serve);
  const handler: RequestHandler = (req, res, next) => {
    // Rutas de la librería que no se usan y no se exponen: administración, códigos por mail o SMS, y la que
    // devuelve el secreto TOTP a quien tenga la sesión y la contraseña.
    if (req.path.startsWith(`${AUTH_BASE_PATH}/admin`) || /\/two-factor\/((send|verify)-otp|get-totp-uri)\/?$/.test(req.path)) {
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
    notifySecurity,
    async reencryptTwoFactor() {
      const { secretConfig } = await auth.$context;
      if (typeof secretConfig === 'string') throw new Error('Falta BETTER_AUTH_SECRETS: no hay una versión vigente');
      const current = `$ba$${secretConfig.currentVersion}$`;
      const again = async (data: string) =>
        symmetricEncrypt({ key: secretConfig, data: await symmetricDecrypt({ key: secretConfig, data }) });
      const old = async () => (await pool.query<{ id: string; secret: string; backupCodes: string }>(
        `SELECT id, secret, "backupCodes" FROM auth."twoFactor"
         WHERE NOT starts_with(secret, $1) OR NOT starts_with("backupCodes", $1)`, [current],
      )).rows;
      let changed = 0;
      // Varias pasadas: mientras corre se puede usar un código de recuperación o activar alguien con el secreto viejo.
      for (let pass = 0; pass < 5; pass += 1) {
        const rows = await old();
        if (rows.length === 0) break;
        let progressed = 0;
        for (const row of rows) {
          try {
            // Solo si la fila sigue igual: un código de recuperación usado en el medio no se revive.
            const { rowCount } = await pool.query(
              'UPDATE auth."twoFactor" SET secret = $2, "backupCodes" = $3 WHERE id = $1 AND secret = $4 AND "backupCodes" = $5',
              [row.id, await again(row.secret), await again(row.backupCodes), row.secret, row.backupCodes],
            );
            progressed += rowCount ?? 0;
          } catch {
            log({ level: 'error', msg: `No se pudo volver a cifrar el segundo factor ${row.id}` });
          }
        }
        changed += progressed;
      }
      return { changed, pending: (await old()).length };
    },
    startCleanup,
    close: () => {
      if (cleanupTimer) clearInterval(cleanupTimer);
      cleanupTimer = null;
      return pool.end();
    },
  };
}
