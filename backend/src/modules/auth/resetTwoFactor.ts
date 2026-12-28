import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

/**
 * Reinicio del segundo factor de quien perdió el teléfono y los códigos de recuperación. Solo por consola
 * (`npm run auth:reset-2fa`): no hay endpoint. Antes de usarlo hay que confirmar la identidad (README del módulo).
 */
export interface ResetTarget {
  userId: string;
  email: string;
  name: string;
  createdAt: Date;
  openSessions: number;
}

export async function findResetTarget(pool: Pool, email: string): Promise<ResetTarget | 'unknown' | 'no-two-factor'> {
  const { rows } = await pool.query<ResetTarget & { enabled: boolean }>(
    `SELECT u.id AS "userId", u.email, u.name, u."createdAt",
            (SELECT count(*)::int FROM auth.session s WHERE s."userId" = u.id AND s."expiresAt" > now()) AS "openSessions",
            (u."twoFactorEnabled" IS TRUE OR EXISTS (SELECT 1 FROM auth."twoFactor" t WHERE t."userId" = u.id)) AS enabled
     FROM auth."user" u WHERE u.email = $1`,
    [email.trim().toLowerCase()],
  );
  const found = rows[0];
  if (!found) return 'unknown';
  const { enabled, ...target } = found;
  return enabled ? target : 'no-two-factor';
}

/** Todo o nada: factor y códigos, sesiones, dispositivos de confianza y la anotación en la auditoría. */
export async function resetTwoFactor(pool: Pool, target: ResetTarget, audit: { actor: string; reason: string }): Promise<void> {
  const client: PoolClient = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM auth."twoFactor" WHERE "userId" = $1', [target.userId]);
    await client.query('UPDATE auth."user" SET "twoFactorEnabled" = false, "updatedAt" = now() WHERE id = $1', [target.userId]);
    await client.query('DELETE FROM auth.session WHERE "userId" = $1', [target.userId]);
    // Dispositivos de confianza, desafíos a medias y links de recuperación pendientes de esa cuenta.
    await client.query('DELETE FROM auth.verification WHERE value = $1', [target.userId]);
    await client.query('DELETE FROM auth.trusted_login WHERE account_key = $1', [
      createHash('sha256').update(target.email).digest('hex'),
    ]);
    await client.query('DELETE FROM auth.attempt_counter WHERE key = $1 OR starts_with(key, $2)', [
      `2fa:pw:${target.userId}`, `2fa:backup:${target.userId}:`,
    ]);
    await client.query('UPDATE auth.second_factor_guard SET failures = 0, locked_until = NULL WHERE user_id = $1', [target.userId]);
    await client.query(
      `INSERT INTO auth.security_event (user_id, event, actor, reason) VALUES ($1, 'two_factor.reset_by_support', $2, $3)`,
      [target.userId, audit.actor, audit.reason],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
