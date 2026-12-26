import type { RequestHandler } from 'express';
import { toNodeHandler } from 'better-auth/node';
import { createBetterAuth } from './betterAuth';

/**
 * Arma Better Auth si hay `AUTH_DATABASE_URL`, `AUTH_BASE_URL` y `BETTER_AUTH_SECRET`.
 * El link de recuperación se guarda en `auth.email_outbox` (no sale ningún mail).
 */
export function buildIdentity(env: NodeJS.ProcessEnv, extra: Partial<Parameters<typeof createBetterAuth>[0]> = {}) {
  const databaseUrl = env.AUTH_DATABASE_URL?.trim();
  const baseUrl = env.AUTH_BASE_URL?.trim().replace(/\/$/, '');
  const secret = env.BETTER_AUTH_SECRET?.trim();
  if (!databaseUrl || !baseUrl || !secret) {
    return null;
  }
  const { auth, pool } = createBetterAuth({
    databaseUrl,
    baseUrl,
    secret,
    ipAddressHeaders: env.AUTH_IP_HEADERS?.split(',').map((h) => h.trim()).filter(Boolean),
    ...extra,
    sendLink: extra.sendLink ?? (async (to, kind, url) => {
      await pool.query('INSERT INTO email_outbox (to_email, kind, link) VALUES ($1, $2, $3)', [to, kind, url]);
    }),
  });
  const handler: RequestHandler = toNodeHandler(auth);
  return { auth, pool, handler };
}
