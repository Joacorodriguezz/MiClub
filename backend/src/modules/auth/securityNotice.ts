import type { Pool } from 'pg';
import { readSupportContact } from '../../config/support';
import type { Mailer } from '../../infrastructure/email/mailer';
import { log } from '../../infrastructure/logging/logger';

/** Avisos por mail de cambios (o intentos) sobre el segundo factor, a la dueña de la cuenta. */
const NOTICES = {
  enabled: ['Se activó el segundo factor en tu cuenta', 'Desde ahora, al ingresar se pide un código de una app de autenticación.'],
  disabled: ['Se desactivó el segundo factor en tu cuenta', 'Desde ahora, para ingresar alcanza con la contraseña.'],
  codes: ['Se generaron códigos de recuperación nuevos', 'Los códigos anteriores dejaron de servir.'],
  locked: [
    'Varios códigos incorrectos en tu cuenta',
    'Alguien puso tu contraseña y después probó varios códigos incorrectos. Frenamos los intentos por un rato.',
  ],
  reset: [
    'Se reinició el segundo factor de tu cuenta',
    'El equipo de MiClub lo quitó y cerró tus sesiones. Podés ingresar con tu contraseña y volver a activarlo.',
  ],
} as const;

export type SecurityNotice = keyof typeof NOTICES;

/**
 * Avisos por cuenta en 24 horas **de cada tipo de cambio** (activar, desactivar, códigos nuevos): quien los repite, con la
 * sesión de otro o por error, no llena el buzón ni gasta el envío de mails de todos. El cupo es de cada tipo para que repetir
 * uno no tape otro: si se desactiva el segundo factor, la dueña se entera. El último avisa que no se van a mandar más.
 */
export const NOTICES_PER_DAY = 3;

/**
 * Deja el cambio en la auditoría y devuelve qué lugar ocupa entre los iguales de la cuenta en 24 horas (1 = el primero).
 * De a uno por cuenta, para que dos simultáneos no ocupen el mismo lugar.
 */
export async function recordSecurityEvent(pool: Pool, userId: string, event: string): Promise<number> {
  const client = await pool.connect();
  let failed = true;
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`security-event:${userId}`]);
    await client.query('INSERT INTO auth.security_event (user_id, event) VALUES ($1, $2)', [userId, event]);
    const { rows } = await client.query<{ place: number }>(
      `SELECT count(*)::int AS place FROM auth.security_event
       WHERE user_id = $1 AND event = $2 AND created_at > now() - interval '24 hours'`,
      [userId, event],
    );
    await client.query('COMMIT');
    failed = false;
    return rows[0]!.place;
  } finally {
    // Con error se cierra la conexión: Postgres deshace lo que quedó abierto.
    client.release(failed);
  }
}

/** Nunca falla: la acción ya ocurrió. Si no se puede avisar, queda en el log. */
export async function sendSecurityNotice(
  { pool, mailer, frontendUrl }: { pool: Pool; mailer: Mailer; frontendUrl: string },
  userId: string,
  notice: SecurityNotice,
  lastToday = false,
): Promise<void> {
  try {
    if (!mailer.available) {
      log({ level: 'warn', msg: `Sin transporte de mails: no se avisó (${notice})` });
      return;
    }
    const { rows } = await pool.query<{ email: string }>('SELECT email FROM auth."user" WHERE id = $1', [userId]);
    if (!rows[0]) return;
    const [subject, what] = NOTICES[notice];
    const more = lastToday ? '\n\nEste cambio se repitió varias veces hoy: si vuelve a pasar, no te avisamos hasta mañana.' : '';
    const help = readSupportContact() ?? 'el administrador de tu club';
    await mailer.send({
      kind: 'security-alert',
      to: rows[0].email,
      subject,
      link: frontendUrl,
      body: `${what}${more}\n\nSi no fuiste vos: cambiá tu contraseña ahora (en el ingreso, «Olvidé mi contraseña») y escribí a ${help}.\n${frontendUrl}`,
    });
  } catch {
    log({ level: 'error', msg: `No se pudo mandar el aviso de seguridad (${notice})` });
  }
}
