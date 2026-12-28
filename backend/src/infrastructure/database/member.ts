import type { PrismaClient } from '@prisma/client';
import { prisma } from './prisma';
import type { TenantTransaction, TenantTransactionOptions } from './tenant';

/** Rol de Postgres de la cuenta del socio: solo lectura, creado por la migración `member_accounts`. */
const MEMBER_ROLE = 'miclub_member';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Ejecuta `fn` como SOCIO: club Y cuenta vinculada, los dos en la base.
 *
 * Asume el rol `miclub_member` (sin ningún privilegio de escritura, sin BYPASSRLS) y fija
 * `app.organization_id` y `app.user_id` (`users.id`) con alcance de transacción. Las
 * políticas RLS del socio dejan ver solo las cuentas de las personas con vínculo vigente
 * de ese usuario en ese club. Sin cualquiera de las dos variables, no devuelve filas.
 *
 * Toda lectura de una ruta del socio pasa por acá, igual que `withTenant` para el club.
 */
export async function withMember<T>(
  organizationId: string,
  userId: string,
  fn: (tx: TenantTransaction) => Promise<T>,
  client: PrismaClient = prisma,
  options: TenantTransactionOptions = {},
): Promise<T> {
  if (!UUID_PATTERN.test(organizationId) || !UUID_PATTERN.test(userId)) {
    throw new Error('organizationId y userId inválidos: se esperaban UUID');
  }
  const prismaOptions = options.timeoutMs === undefined ? undefined : { timeout: options.timeoutMs };
  return client.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL ROLE ${MEMBER_ROLE}`);
    await tx.$queryRaw`SELECT set_config('app.organization_id', ${organizationId}, true), set_config('app.user_id', ${userId}, true)`;
    return fn(tx);
  }, prismaOptions);
}
