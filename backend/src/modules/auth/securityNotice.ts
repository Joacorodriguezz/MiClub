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
 * Avisos de cambios (activar, desactivar, códigos nuevos) por cuenta en 24 horas: quien los repite, con la sesión de otro o
 * por error, no llena el buzón ni gasta el envío de mails de todos. El último dice que es el último, así nadie puede agotar
 * el tope para tapar un cambio sin que la dueña se entere. Todos quedan en la auditoría.
 */
export const NOTICES_PER_DAY = 6;

/** Qué lugar ocupa el evento `id` entre los `events` de la cuenta de las últimas 24 horas (1 = el primero). */
export async function noticesToday(pool: Pool, userId: string, id: string, events: string[]): Promise<number> {
  const { rows } = await pool.query<{ place: number }>(
    `SELECT count(*)::int AS place FROM auth.security_event
     WHERE user_id = $1 AND id <= $2 AND event = ANY($3) AND created_at > now() - interval '24 hours'`,
    [userId, id, events],
  );
  return rows[0]!.place;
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
    const more = lastToday ? '\n\nHubo muchos cambios seguidos en tu cuenta: hasta mañana no te avisamos los que sigan.' : '';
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
