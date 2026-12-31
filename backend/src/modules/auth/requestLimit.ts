import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { AUTH_BASE_PATH } from './identityConstants';

/**
 * Tope general de `/api/auth/*`, con ventana FIJA en Postgres (`auth.hit_attempt`, atómica entre réplicas). Reemplaza al
 * de Better Auth, que vuelve a cero recién cuando la IP pasa toda la ventana sin pedidos: un club con varias personas
 * detrás de la misma conexión y uso continuo terminaba bloqueado.
 *
 * - Leer (`/get-session`) o renovar (`/token`) una sesión VÁLIDA cuenta por sesión, no por IP.
 * - Todo lo demás, y esas dos rutas sin una sesión válida (un token inventado o cerrado), cuenta por IP y operación.
 * Los topes por cuenta (contraseña, recuperación, segundo factor) son aparte: viven en los hooks.
 */
export interface Limit { window: number; max: number }

export interface RequestLimits {
  requestsPerIp: Limit;
  requestsPerSession: Limit;
  resetPerIp: Limit;
  twoFactorPerIp: Limit;
}

const SESSION_PATHS = new Set(['/get-session', '/token']);
/** Better Auth usa este nombre, con `__Secure-` cuando la cookie es segura. El valor es `token.firma`. */
const SESSION_COOKIE = /(?:^|;)\s*(?:__Secure-)?better-auth\.session_token=([^;]+)/;

/** El tope por IP de cada operación que se reconoce. Todo lo que no está acá es `otra`. */
const OPERATIONS = new Map<string, (limits: RequestLimits) => Limit>([
  ['/sign-in/email', (l) => l.requestsPerIp],
  ['/request-password-reset', (l) => l.resetPerIp],
  ['/reset-password', () => ({ window: 60, max: 10 })],
  ['/reset-password/:token', (l) => l.requestsPerIp],
  ...['verify-totp', 'verify-backup-code', 'enable', 'disable', 'generate-backup-codes', 'get-totp-uri']
    .map((name) => [`/two-factor/${name}`, (l: RequestLimits) => l.twoFactorPerIp] as const),
  // Los topes que la librería trae para rutas de credenciales.
  ...['/sign-in/social', '/sign-up/email', '/change-password', '/change-email']
    .map((path) => [path, () => ({ window: 10, max: 3 })] as const),
  ...['/send-verification-email', '/forget-password'].map((path) => [path, () => ({ window: 60, max: 3 })] as const),
  ...['/get-session', '/token', '/jwks', '/sign-out', '/list-sessions', '/update-session', '/update-user',
    '/revoke-session', '/revoke-sessions', '/revoke-other-sessions']
    .map((path) => [path, (l: RequestLimits) => l.requestsPerIp] as const),
]);

/**
 * Ruta (bajo `/api/auth`) → operación, de un conjunto finito: cada operación es un contador en la base y el cliente
 * no puede crear contadores nuevos inventando rutas.
 */
export function operationOf(path: string): string {
  const clean = path.replace(/\/+$/, '');
  if (/^\/reset-password\/[^/]+$/.test(clean)) return '/reset-password/:token';
  return OPERATIONS.has(clean) ? clean : 'otra';
}

function sessionToken(cookies: string | undefined): string | null {
  const raw = SESSION_COOKIE.exec(cookies ?? '')?.[1];
  if (!raw) return null;
  try {
    const value = decodeURIComponent(raw);
    return value.slice(0, value.lastIndexOf('.')) || null;
  } catch {
    return null;
  }
}

/** Segundos que faltan para que se abra la ventana de un contador. */
export async function secondsLeft(pool: Pool, key: string, windowSeconds: number): Promise<number> {
  const { rows } = await pool.query<{ left: number }>(
    `SELECT ceil(extract(epoch FROM window_start + make_interval(secs => $2) - now()))::int AS left
     FROM auth.attempt_counter WHERE key = $1`,
    [key, windowSeconds],
  );
  return Math.min(Math.max(rows[0]?.left ?? windowSeconds, 1), windowSeconds);
}

export interface Rejection { retryAfter: number; message: string }

/** Cuenta el pedido. `null` = pasa. */
export async function limitRequest(
  pool: Pool,
  limits: RequestLimits,
  { url, cookies, ip }: { url: string; cookies: string | undefined; ip: string },
): Promise<Rejection | null> {
  const operation = operationOf(url.slice(AUTH_BASE_PATH.length));

  const token = SESSION_PATHS.has(operation) ? sessionToken(cookies) : null;
  if (token) {
    const { window, max } = limits.requestsPerSession;
    const { rows } = await pool.query<{ ok: boolean; key: string }>(
      `SELECT auth.hit_attempt('rl:s:' || id || $2, $3, $4) AS ok, 'rl:s:' || id || $2 AS key
       FROM auth.session WHERE token = $1 AND "expiresAt" > now()`,
      [token, operation, window, max],
    );
    const session = rows[0];
    if (session?.ok) return null;
    if (session) {
      return {
        retryAfter: await secondsLeft(pool, session.key, window),
        message: 'Demasiados pedidos seguidos. Esperá un momento y probá de nuevo. Tu sesión sigue abierta.',
      };
    }
  }

  const { window, max } = (OPERATIONS.get(operation) ?? ((l: RequestLimits) => l.requestsPerIp))(limits);
  const key = `rl:ip:${createHash('sha256').update(ip).digest('hex')}:${operation}`;
  const { rows } = await pool.query<{ ok: boolean }>('SELECT auth.hit_attempt($1, $2, $3) AS ok', [key, window, max]);
  if (rows[0]?.ok) return null;
  return {
    retryAfter: await secondsLeft(pool, key, window),
    message: 'Demasiados pedidos desde esta conexión. Esperá un momento y probá de nuevo.',
  };
}
