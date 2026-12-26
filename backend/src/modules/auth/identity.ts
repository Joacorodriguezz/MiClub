import { createHash } from 'node:crypto';
import type { RequestHandler } from 'express';
import { createLocalJWKSet, errors as joseErrors, type JSONWebKeySet, type JWTVerifyGetKey } from 'jose';
import { Pool } from 'pg';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { toNodeHandler } from 'better-auth/node';
import { admin, bearer, jwt } from 'better-auth/plugins';
import type { AuthEnv } from '../../config/auth';
import { createOutboxMailer } from '../../infrastructure/email/outbox';
import type { Mailer } from '../../infrastructure/email/mailer';
import { log } from '../../infrastructure/logging/logger';
import type { IdentityPort } from '../../shared/types/identity';
import { CLIENT_IP_HEADER, stampClientIp } from './clientIp';
import { AUTH_BASE_PATH, JWT_AUDIENCE, JWT_LIFETIME } from './identityConstants';
import { PASSWORD_MAX, PASSWORD_MIN, passwordProblem } from './password';

export { AUTH_BASE_PATH, JWT_AUDIENCE, JWT_LIFETIME };

export interface IdentityLimits {
  /** Intentos de ingreso por IP real por ventana. */
  signInPerIp: { window: number; max: number };
  /** Intentos de ingreso por cuenta (mail) por ventana, sin importar desde qué IP. */
  signInPerAccount: { window: number; max: number };
  /** Pedidos de recuperación por cuenta. */
  resetPerAccount: { window: number; max: number };
  resetPerIp: { window: number; max: number };
}

export const DEFAULT_LIMITS: IdentityLimits = {
  signInPerIp: { window: 60, max: 10 },
  signInPerAccount: { window: 600, max: 10 },
  resetPerAccount: { window: 3600, max: 5 },
  resetPerIp: { window: 60, max: 5 },
};

export interface Identity extends IdentityPort {
  /** Monta en `/api/auth/*`: antes de `express.json()`, la librería lee el body por su cuenta. */
  handler: RequestHandler;
  keys: JWTVerifyGetKey;
  sessionAlive(sessionId: string): Promise<boolean>;
  /** Solo tests y el seed. */
  api: ReturnType<typeof betterAuth>['api'];
  pool: Pool;
  close(): Promise<void>;
}

export interface IdentityOptions {
  env: AuthEnv;
  limits?: Partial<IdentityLimits>;
  /** Tests: otro transporte de mail. Por defecto, el outbox. */
  mailer?: (pool: Pool) => Mailer;
}

const sha = (value: string) => createHash('sha256').update(value).digest('hex');

/**
 * Better Auth con las tablas en el esquema `auth` (conexión `pg` propia del rol
 * `miclub_auth`), ids UUID, registro público cerrado, ES256 con JWKS propio y JWT de
 * 5 minutos. Ver el ADR 0002.
 */
export function createIdentity({ env, limits: overrides, mailer: makeMailer }: IdentityOptions): Identity {
  const limits = { ...DEFAULT_LIMITS, ...overrides };
  const pool = new Pool({ connectionString: env.databaseUrl, options: '-c search_path=auth', max: 10 });
  const mailer = makeMailer ? makeMailer(pool) : createOutboxMailer(pool);

  const hit = async (key: string, windowSeconds: number, max: number): Promise<boolean> => {
    const { rows } = await pool.query<{ ok: boolean }>('SELECT auth.hit_attempt($1, $2, $3) AS ok', [key, windowSeconds, max]);
    return rows[0]?.ok === true;
  };
  const tooMany = () => new APIError('TOO_MANY_REQUESTS', { message: 'Demasiados intentos. Esperá unos minutos y probá de nuevo.' });

  const auth = betterAuth({
    appName: 'MiClub',
    baseURL: env.baseUrl,
    basePath: AUTH_BASE_PATH,
    secret: env.secret,
    database: pool,
    telemetry: { enabled: false },
    trustedOrigins: env.trustedOrigins,
    advanced: {
      database: { generateId: 'uuid' },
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
      window: 60,
      max: 120,
      customRules: {
        '/sign-in/email': limits.signInPerIp,
        '/request-password-reset': limits.resetPerIp,
        '/reset-password': { window: 60, max: 10 },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        if (ctx.path === '/sign-in/email' || ctx.path === '/request-password-reset') {
          const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
          if (email) {
            const rule = ctx.path === '/sign-in/email' ? limits.signInPerAccount : limits.resetPerAccount;
            // Por cuenta, desde cualquier IP, exista o no la cuenta: la respuesta es la misma.
            if (!(await hit(`acct:${sha(`${ctx.path}|${email}`)}`, rule.window, rule.max))) throw tooMany();
          }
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
    },
    plugins: [
      admin(),
      bearer(),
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
    close: () => pool.end(),
  };
}
