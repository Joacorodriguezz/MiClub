import { createHash } from 'node:crypto';
import { readMailTransport, type MailTransportName } from '../infrastructure/email/mailer';
import { isDemoMode } from './demoMode';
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
  /**
   * Rotación de `BETTER_AUTH_SECRET`: `BETTER_AUTH_SECRETS="2:NUEVO,1:VIEJO"`. El primero cifra (y firma); todos
   * descifran. Lo que se guardó con el secreto simple (sin versión) se descifra con `BETTER_AUTH_SECRET`.
   * Ver el README del módulo. Sin la variable, undefined: un solo secreto.
   */
  secrets?: { version: number; value: string }[];
  frontendUrl: string;
  /** Orígenes del navegador que pueden llamar a la API. */
  trustedOrigins: string[];
  sessionHours: number;
  /** Solo con `MAIL_TRANSPORT=outbox` explícito. Null: los mails no salen. */
  mailTransport: MailTransportName | null;
  /** `AUTH_TWO_FACTOR_ENABLED=true`: se puede activar el segundo factor. Apagado mientras la web no tenga la pantalla. */
  twoFactorEnrollment: boolean;
}

const stripSlash = (value: string) => value.trim().replace(/\/+$/, '');

/** Orígenes del navegador de confianza: el del frontend y los de `CORS_ORIGIN`. Sin barra final. */
export function readTrustedOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const frontendUrl = stripSlash(env.FRONTEND_URL || 'http://localhost:5173');
  const origins = (env.CORS_ORIGIN ?? '').split(',').map((o) => stripSlash(o)).filter(Boolean);
  return [...new Set([frontendUrl, ...origins])];
}

/**
 * `BETTER_AUTH_SECRETS="2:nuevo,1:viejo"` (versión:secreto, el primero es el vigente). Lanza si está mal formada:
 * un secreto mal leído dejaría las claves guardadas sin poder descifrarse, y mejor que la API no arranque.
 */
export function readAuthSecrets(env: NodeJS.ProcessEnv = process.env): { version: number; value: string }[] | undefined {
  const raw = env.BETTER_AUTH_SECRETS?.trim();
  if (!raw) return undefined;
  const seen = new Set<number>();
  return raw.split(',').map((entry, index) => {
    const at = entry.indexOf(':');
    const version = Number(entry.slice(0, at).trim());
    const value = entry.slice(at + 1).trim();
    if (at < 1 || !Number.isInteger(version) || version < 0 || !value) {
      throw new Error(`BETTER_AUTH_SECRETS: la entrada ${index + 1} no tiene el formato "<versión>:<secreto>".`);
    }
    if (seen.has(version)) throw new Error(`BETTER_AUTH_SECRETS: la versión ${version} está repetida.`);
    seen.add(version);
    return { version, value };
  });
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
    baseUrl, databaseUrl, secret, frontendUrl, secrets: readAuthSecrets(env),
    trustedOrigins: readTrustedOrigins(env),
    sessionHours: Number.isFinite(hours) && hours > 0 ? hours : 12,
    mailTransport: readMailTransport(env),
    twoFactorEnrollment: env.AUTH_TWO_FACTOR_ENABLED?.trim().toLowerCase() === 'true',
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
  const rotating = env.BETTER_AUTH_SECRETS?.trim();
  if (rotating) {
    try {
      const weak = readAuthSecrets(env)!.find((s) => s.value.length < 32 || sha256(s.value) === RETIRED_PUBLIC_SECRET_SHA256);
      if (weak) return `BETTER_AUTH_SECRETS: el secreto de la versión ${weak.version} es público o tiene menos de 32 caracteres.`;
    } catch (error) {
      return (error as Error).message;
    }
  }
  // Muestra con datos inventados (`config/demoMode.ts`): los secretos ya se exigieron arriba.
  if (isDemoMode(env)) return null;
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
