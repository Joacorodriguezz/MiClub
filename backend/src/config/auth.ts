/**
 * Secreto de desarrollo del compose. La API se niega a arrancar en producción con él:
 * cualquiera que lea el repo podría firmar tokens.
 */
export const DEV_AUTH_SECRET = 'miclub-desarrollo-local-no-usar-en-produccion-0123456789';

export interface AuthEnv {
  /** Origen público de la API, sin barra final. Es el emisor de los JWT. */
  baseUrl: string;
  /** Conexión del rol `miclub_auth`: solo ve el esquema `auth`. */
  databaseUrl: string;
  secret: string;
  frontendUrl: string;
  /** Orígenes del navegador que pueden llamar a la API. */
  trustedOrigins: string[];
  sessionHours: number;
}

const stripSlash = (value: string) => value.trim().replace(/\/+$/, '');

/** Null si falta algo de la identidad: sin identidad no hay auth (la API responde 503). */
export function readAuthEnv(env: NodeJS.ProcessEnv = process.env): AuthEnv | null {
  const baseUrl = stripSlash(env.AUTH_BASE_URL ?? '');
  const databaseUrl = env.AUTH_DATABASE_URL?.trim();
  const secret = env.BETTER_AUTH_SECRET?.trim();
  if (!/^https?:\/\//.test(baseUrl) || !databaseUrl || !secret) return null;
  const frontendUrl = stripSlash(env.FRONTEND_URL || 'http://localhost:5173');
  const origins = (env.CORS_ORIGIN ?? '').split(',').map((o) => stripSlash(o)).filter(Boolean);
  const hours = Number(env.AUTH_SESSION_HOURS ?? 12);
  return {
    baseUrl, databaseUrl, secret, frontendUrl,
    trustedOrigins: [...new Set([frontendUrl, ...origins])],
    sessionHours: Number.isFinite(hours) && hours > 0 ? hours : 12,
  };
}

/**
 * Configuración que no puede llegar a producción. Devuelve el motivo, o null.
 * Un `outbox` con links de recuperación es una puerta a cualquier cuenta; el secreto de
 * desarrollo y el cobro simulado tampoco.
 */
export function validateAuthProductionEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.NODE_ENV !== 'production') return null;
  if (!env.BETTER_AUTH_SECRET?.trim()) return 'BETTER_AUTH_SECRET es obligatorio cuando NODE_ENV=production.';
  if (env.BETTER_AUTH_SECRET.trim() === DEV_AUTH_SECRET || env.BETTER_AUTH_SECRET.trim().length < 32) {
    return 'BETTER_AUTH_SECRET es el de desarrollo o tiene menos de 32 caracteres: no puede usarse en producción.';
  }
  if (env.PAYMENTS_PROVIDER?.trim().toLowerCase() === 'fake') {
    return 'PAYMENTS_PROVIDER=fake no puede usarse en producción.';
  }
  const transport = (env.MAIL_TRANSPORT?.trim() || 'outbox').toLowerCase();
  if (transport === 'outbox') {
    return 'MAIL_TRANSPORT=outbox no puede usarse en producción: guarda los links de recuperación en la base.';
  }
  // Ningún transporte real está implementado todavía: producción queda bloqueada hasta que exista.
  return `MAIL_TRANSPORT "${transport}" no está implementado.`;
}
