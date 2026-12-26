import { createHash } from 'node:crypto';
import { readMailTransport, type MailTransportName } from '../infrastructure/email/mailer';
import { isProductionLike } from './environment';

/**
 * SHA-256 del secreto fijo que tuvo el compose en versiones anteriores del repo (quedó en el
 * historial de git, así que es público). Se guarda el hash, no el valor: la API se niega a
 * arrancar en producción con él. El compose ya no trae ningún secreto fijo (`npm run local:init`).
 */
const RETIRED_PUBLIC_SECRET_SHA256 = '7847feb35559b74cf699d8dc801419c0b364157485a4168eca8800c3ff19e38e';
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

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
  /** Solo con `MAIL_TRANSPORT=outbox` explícito. Null: los mails no salen. */
  mailTransport: MailTransportName | null;
}

const stripSlash = (value: string) => value.trim().replace(/\/+$/, '');

/** Orígenes del navegador de confianza: el del frontend y los de `CORS_ORIGIN`. Sin barra final. */
export function readTrustedOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const frontendUrl = stripSlash(env.FRONTEND_URL || 'http://localhost:5173');
  const origins = (env.CORS_ORIGIN ?? '').split(',').map((o) => stripSlash(o)).filter(Boolean);
  return [...new Set([frontendUrl, ...origins])];
}

/** Null si falta algo de la identidad: sin identidad no hay auth (la API responde 503). */
export function readAuthEnv(env: NodeJS.ProcessEnv = process.env): AuthEnv | null {
  const baseUrl = stripSlash(env.AUTH_BASE_URL ?? '');
  const databaseUrl = env.AUTH_DATABASE_URL?.trim();
  const secret = env.BETTER_AUTH_SECRET?.trim();
  if (!/^https?:\/\//.test(baseUrl) || !databaseUrl || !secret) return null;
  const frontendUrl = stripSlash(env.FRONTEND_URL || 'http://localhost:5173');
  const hours = Number(env.AUTH_SESSION_HOURS ?? 12);
  return {
    baseUrl, databaseUrl, secret, frontendUrl,
    trustedOrigins: readTrustedOrigins(env),
    sessionHours: Number.isFinite(hours) && hours > 0 ? hours : 12,
    mailTransport: readMailTransport(env),
  };
}

/**
 * Configuración que no puede llegar a producción. Devuelve el motivo, o null.
 * Producción es todo lo que no sea `NODE_ENV=development|test` explícito: un `NODE_ENV` ausente cuenta como producción.
 * Un `outbox` con links de recuperación es una puerta a cualquier cuenta; el secreto de
 * desarrollo y el cobro simulado tampoco.
 */
export function validateAuthProductionEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  if (!isProductionLike(env)) return null;
  if (!env.BETTER_AUTH_SECRET?.trim()) return 'BETTER_AUTH_SECRET es obligatorio fuera de development y test (y sin NODE_ENV).';
  if (sha256(env.BETTER_AUTH_SECRET.trim()) === RETIRED_PUBLIC_SECRET_SHA256 || env.BETTER_AUTH_SECRET.trim().length < 32) {
    return 'BETTER_AUTH_SECRET es un valor público de desarrollo o tiene menos de 32 caracteres: no puede usarse en producción.';
  }
  if (env.PAYMENTS_PROVIDER?.trim().toLowerCase() === 'fake') {
    return 'PAYMENTS_PROVIDER=fake no puede usarse en producción.';
  }
  const transport = env.MAIL_TRANSPORT?.trim().toLowerCase();
  if (!transport) return 'MAIL_TRANSPORT es obligatorio en producción y no hay un valor por defecto: ningún transporte real está implementado todavía.';
  if (transport === 'outbox') {
    return 'MAIL_TRANSPORT=outbox no puede usarse en producción: guarda los links de recuperación en la base.';
  }
  // Ningún transporte real está implementado todavía: producción queda bloqueada hasta que exista.
  return `MAIL_TRANSPORT "${transport}" no está implementado.`;
}
