import type { Pool } from 'pg';

/**
 * Espera creciente por cuenta para el código de la app: cada 5 fallas seguidas se frena 1, 5, 15 y después 60 minutos.
 * Acertar, o un día sin fallas, vuelve a cero. Son unas 120 pruebas por día como máximo (de 10⁶ códigos), y el dueño
 * nunca queda afuera: el código de recuperación y los dispositivos de confianza van por otro lado.
 */
export const FAILURES_PER_STEP = 5;
export const LOCK_MINUTES = [1, 5, 15, 60];

export interface Reservation {
  /** Segundos que faltan: el pedido no se evalúa. */
  waitSeconds?: number;
  /** Este intento, si falla, deja la cuenta frenada. */
  locks: boolean;
}

/** Cuenta el intento como falla ANTES de verificar (atómico: en paralelo no entran de más). */
export async function reserveAttempt(pool: Pool, userId: string): Promise<Reservation> {
  const next = "CASE WHEN g.last_failure < now() - interval '24 hours' THEN 1 ELSE g.failures + 1 END";
  const { rows } = await pool.query<{ locks: boolean }>(
    `INSERT INTO auth.second_factor_guard AS g (user_id, failures, last_failure) VALUES ($1, 1, now())
     ON CONFLICT (user_id) DO UPDATE SET
       failures = ${next},
       last_failure = now(),
       locked_until = CASE WHEN (${next}) % $2 = 0
         THEN now() + make_interval(mins => ($3::int[])[LEAST((${next}) / $2, cardinality($3::int[]))]) END
     WHERE g.locked_until IS NULL OR g.locked_until <= now()
     RETURNING locked_until IS NOT NULL AS locks`,
    [userId, FAILURES_PER_STEP, LOCK_MINUTES],
  );
  if (rows[0]) return { locks: rows[0].locks };
  const left = await pool.query<{ seconds: number }>(
    'SELECT ceil(extract(epoch FROM locked_until - now()))::int AS seconds FROM auth.second_factor_guard WHERE user_id = $1',
    [userId],
  );
  return { waitSeconds: Math.max(left.rows[0]?.seconds ?? 1, 1), locks: false };
}

/** El código entró: se olvidan las fallas. */
export async function clearFailures(pool: Pool, userId: string): Promise<void> {
  await pool.query('UPDATE auth.second_factor_guard SET failures = 0, locked_until = NULL WHERE user_id = $1', [userId]);
}

/** El intento no llegó a responderse (sin conexión): no cuenta. Solo saca la espera si la puso él, no la de otro. */
export async function revertAttempt(pool: Pool, userId: string, locked: boolean): Promise<void> {
  await pool.query(
    `UPDATE auth.second_factor_guard SET failures = GREATEST(failures - 1, 0),
       locked_until = CASE WHEN $2 THEN NULL ELSE locked_until END WHERE user_id = $1`,
    [userId, locked],
  );
}

/** true a lo sumo una vez por día y por cuenta: para no mandar un mail por cada bloqueo. */
export async function claimNotice(pool: Pool, userId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    `INSERT INTO auth.second_factor_guard AS g (user_id, failures, notified_at) VALUES ($1, 0, now())
     ON CONFLICT (user_id) DO UPDATE SET notified_at = now()
     WHERE g.notified_at IS NULL OR g.notified_at < now() - interval '24 hours'`,
    [userId],
  );
  return (rowCount ?? 0) > 0;
}
