import type { PrismaClient } from '@prisma/client';
import type { Crypto } from '../../infrastructure/crypto/crypto';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { tryLockCredentials } from './credentials';

export interface ReencryptResult {
  /** Cuentas de cobro que pasaron a la clave nueva. */
  changed: number;
  /** Las que no se pudieron abrir con ninguna de las dos claves, o que se estaban renovando o cambiaron en el medio. */
  pending: number;
}

interface Sealed { provider: string; providerUserId: string; accessTokenEnc: string | null; refreshTokenEnc: string | null }
type Tokens = Pick<Sealed, 'accessTokenEnc' | 'refreshTokenEnc'>;

/**
 * Vuelve a cifrar con la clave actual las credenciales de cobro de todos los clubes (las conectadas y las que se
 * conservan de cuentas reemplazadas). Se puede repetir: lo que ya está con la clave actual no se toca.
 */
export async function reencryptCredentials(client: PrismaClient, crypto: Crypto): Promise<ReencryptResult> {
  const organizations = await client.$queryRaw<{ id: string }[]>`SELECT app_organizations_with_credentials() AS id`;
  const result: ReencryptResult = { changed: 0, pending: 0 };

  for (const { id: organizationId } of organizations) {
    const reseal = (sealed: string | null) => (sealed ? crypto.reseal(sealed, organizationId) : sealed);
    /**
     * Comparte el turno con la renovación de tokens: si se escribiera mientras el proveedor ya entregó los nuevos, al
     * guardarlos no encontrarían la fila y se perderían. Ocupado: queda pendiente. `save` escribe solo si sigue como se leyó.
     */
    const move = async <T extends Sealed>(tx: TenantTransaction, row: T, save: (row: T, next: Tokens) => Promise<{ count: number }>) => {
      let next: Tokens;
      try {
        next = { accessTokenEnc: reseal(row.accessTokenEnc), refreshTokenEnc: reseal(row.refreshTokenEnc) };
      } catch {
        result.pending += 1;
        return;
      }
      if (next.accessTokenEnc === row.accessTokenEnc && next.refreshTokenEnc === row.refreshTokenEnc) return;
      if (!await tryLockCredentials(tx, organizationId, row.provider, row.providerUserId)) {
        result.pending += 1;
        return;
      }
      const { count } = await save(row, next);
      if (count > 0) result.changed += 1;
      else result.pending += 1;
    };

    await withTenant(organizationId, async (tx) => {
      for (const row of await tx.paymentIntegration.findMany({ where: { organizationId } })) {
        await move(tx, row, ({ provider, accessTokenEnc, refreshTokenEnc }, next) => tx.paymentIntegration.updateMany({
          where: { organizationId, provider, accessTokenEnc, refreshTokenEnc },
          data: { accessTokenEnc: next.accessTokenEnc ?? '', refreshTokenEnc: next.refreshTokenEnc },
        }));
      }
      for (const row of await tx.paymentRetiredAccount.findMany({ where: { organizationId } })) {
        await move(tx, row, ({ provider, providerUserId, accessTokenEnc, refreshTokenEnc }, next) => tx.paymentRetiredAccount.updateMany({
          where: { organizationId, provider, providerUserId, accessTokenEnc, refreshTokenEnc }, data: next,
        }));
      }
    }, client);
  }
  return result;
}
