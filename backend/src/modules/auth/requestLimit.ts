import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { AUTH_BASE_PATH } from './identityConstants';

/**
 * Tope general de `/api/auth/*`, con ventana FIJA en Postgres (`auth.hit_attempt`, atómica entre réplicas). Reemplaza al
 * de Better Auth, que vuelve a cero recién cuando la IP pasa toda la ventana sin pedidos: un club con varias personas
 * detrás de la misma conexión y uso continuo terminaba bloqueado.
 *
 * - Leer (`/get-session`) o renovar (`/token`) una sesión VÁLIDA cuenta por sesión, no por IP.
 * - Todo lo demás, y esas dos rutas sin una sesión válida (un token inventado o cerrado), cuenta por IP y ruta.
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

function ruleFor(path: string, limits: RequestLimits): Limit {
  if (path === '/sign-in/email') return limits.requestsPerIp;
  if (path === '/request-password-reset') return limits.resetPerIp;
  if (path === '/reset-password') return { window: 60, max: 10 };
  if (path.startsWith('/two-factor/')) return limits.twoFactorPerIp;
  // Los topes que la librería trae para rutas de credenciales.
  if (['/sign-in', '/sign-up', '/change-password', '/change-email'].some((p) => path.startsWith(p))) return { window: 10, max: 3 };
  if (path === '/send-verification-email' || path.startsWith('/forget-password')) return { window: 60, max: 3 };
  return limits.requestsPerIp;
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
  const path = url.slice(AUTH_BASE_PATH.length).replace(/\/+$/, '');
  // Una ruta inventada y larga no puede hacer crecer la clave.
  const bucket = path.length <= 60 ? path : 'otra';

  const token = SESSION_PATHS.has(path) ? sessionToken(cookies) : null;
  if (token) {
    const { window, max } = limits.requestsPerSession;
    const { rows } = await pool.query<{ ok: boolean; key: string }>(
      `SELECT auth.hit_attempt('rl:s:' || id || $2, $3, $4) AS ok, 'rl:s:' || id || $2 AS key
       FROM auth.session WHERE token = $1 AND "expiresAt" > now()`,
      [token, bucket, window, max],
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

  const { window, max } = ruleFor(path, limits);
  const key = `rl:ip:${createHash('sha256').update(ip).digest('hex')}${bucket}`;
  const { rows } = await pool.query<{ ok: boolean }>('SELECT auth.hit_attempt($1, $2, $3) AS ok', [key, window, max]);
  if (rows[0]?.ok) return null;
  return {
    retryAfter: await secondsLeft(pool, key, window),
    message: 'Demasiados pedidos desde esta conexión. Esperá un momento y probá de nuevo.',
  };
}
