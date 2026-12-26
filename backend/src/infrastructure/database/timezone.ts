import type { PrismaClient } from '@prisma/client';

/**
 * La sesión de la base tiene que estar en UTC. Con otra zona, `@prisma/adapter-pg`
 * interpreta mal las fechas (`date`, `timestamp`) y los trabajos programados dejan de
 * arrancar. La zona del negocio es otra cosa: los períodos y vencimientos se calculan
 * en America/Argentina/Buenos_Aires en el código (regla 7), no en la sesión.
 */
const UTC_NAMES = new Set(['utc', 'etc/utc', 'etc/uct', 'uct', 'etc/zulu', 'zulu', 'etc/universal', 'universal']);

export const isUtcTimeZone = (name: string): boolean => UTC_NAMES.has(name.trim().toLowerCase());

export function timezoneProblem(timeZone: string): string | null {
  if (isUtcTimeZone(timeZone)) return null;
  return (
    `La sesión de la base está en la zona horaria "${timeZone}" y tiene que ser UTC. ` +
    'Configurala en el servidor (postgresql.conf: timezone = \'UTC\') o con ' +
    "ALTER DATABASE <base> SET timezone TO 'UTC' y ALTER ROLE <rol> SET timezone TO 'UTC'."
  );
}

/** Falla con un mensaje claro si la conexión de la API no está en UTC. */
export async function assertDatabaseUtc(client: PrismaClient): Promise<void> {
  const [row] = await client.$queryRaw<{ tz: string }[]>`SELECT current_setting('TimeZone') AS tz`;
  const problem = timezoneProblem(row?.tz ?? 'desconocida');
  if (problem) throw new Error(problem);
}
