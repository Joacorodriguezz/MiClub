import type { PaymentIntegration } from '@prisma/client';
import type { Services } from '../../config/services';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { type PaymentProvider, ProviderAuthError, type ProviderContext } from '../../infrastructure/payments/provider';
import type { Crypto } from '../../infrastructure/crypto/crypto';

/**
 * Cuentas de cobro que dejaron de usarse (ADR 0003). Mientras tengan cobros abiertos se conservan
 * sus credenciales cifradas para poder acreditar lo que se pague con un link ya entregado.
 */

/** Cuánto después de vencer un checkout se sigue esperando su aviso. */
const GRACE_MS = 72 * 3600_000;
/** Recién pagado: todavía pueden llegar avisos del mismo cobro. */
const PAID_GRACE_MS = 3600_000;

/** Cobros de esa cuenta por los que todavía puede entrar plata o llegar un aviso. */
const retainedCheckouts = (tx: TenantTransaction, organizationId: string, provider: string, providerUserId: string) =>
  tx.paymentIntent.aggregate({
    where: {
      organizationId, provider, expiresAt: { gt: new Date(Date.now() - GRACE_MS) },
      AND: [
        { OR: [{ providerUserId }, { providerUserId: null }] },
        { OR: [{ status: 'CREATED' }, { updatedAt: { gt: new Date(Date.now() - PAID_GRACE_MS) } }] },
      ],
    },
    _max: { expiresAt: true },
  });

/**
 * Se llama antes de reemplazar o desconectar una cuenta. El registro queda siempre, para reconocer
 * sus avisos (una devolución puede llegar meses después). Las credenciales solo se retienen con
 * cobros abiertos y si `keepCredentials` (no cuando el dueño desconectó o el proveedor las rechazaba).
 */
export async function retireAccount(
  tx: TenantTransaction,
  row: Pick<PaymentIntegration, 'organizationId' | 'provider' | 'providerUserId' | 'accessTokenEnc' | 'refreshTokenEnc' | 'tokenExpiresAt'>,
  keepCredentials: boolean,
) {
  const { organizationId, provider, providerUserId } = row;
  const latest = (await retainedCheckouts(tx, organizationId, provider, providerUserId))._max.expiresAt;
  const keep = keepCredentials && Boolean(latest);
  const data = {
    accessTokenEnc: keep ? row.accessTokenEnc : null,
    refreshTokenEnc: keep ? row.refreshTokenEnc : null,
    tokenExpiresAt: keep ? row.tokenExpiresAt : null,
    keepUntil: latest ? new Date(latest.getTime() + GRACE_MS) : new Date(),
    retiredAt: new Date(),
    closedAt: null,
  };
  await tx.paymentRetiredAccount.upsert({
    where: { organizationId_provider_providerUserId: { organizationId, provider, providerUserId } },
    create: { organizationId, provider, providerUserId, ...data },
    update: data,
  });
}

const NO_CREDENTIALS = { accessTokenEnc: null, refreshTokenEnc: null, tokenExpiresAt: null };

/** La cuenta volvió a conectarse: la copia retenida sobra. */
export const reinstateAccount = (tx: TenantTransaction, organizationId: string, provider: string, providerUserId: string) =>
  tx.paymentRetiredAccount.updateMany({
    where: { organizationId, provider, providerUserId }, data: { ...NO_CREDENTIALS, closedAt: null },
  });

/** Borra las credenciales retenidas que ya no tienen cobros abiertos. */
export async function purgeRetiredAccounts(tx: TenantTransaction, organizationId: string) {
  const rows = await tx.paymentRetiredAccount.findMany({
    where: { organizationId, accessTokenEnc: { not: null } }, select: { provider: true, providerUserId: true },
  });
  for (const { provider, providerUserId } of rows) {
    if ((await retainedCheckouts(tx, organizationId, provider, providerUserId))._max.expiresAt) continue;
    await tx.paymentRetiredAccount.update({
      where: { organizationId_provider_providerUserId: { organizationId, provider, providerUserId } }, data: NO_CREDENTIALS,
    });
  }
}

/** Deja de recibir los avisos de esa cuenta que no coincidan con un cobro de MiClub. */
export const closeAccount = (tx: TenantTransaction, organizationId: string, provider: string, providerUserId: string) =>
  tx.paymentRetiredAccount.upsert({
    where: { organizationId_provider_providerUserId: { organizationId, provider, providerUserId } },
    create: { organizationId, provider, providerUserId, keepUntil: new Date(), closedAt: new Date() },
    update: { closedAt: new Date() },
  });

/**
 * ¿Es un aviso que el dueño pidió no recibir? Solo si cerró la cuenta, no hay un pago asentado con
 * ese id y tampoco queda un cobro sin acreditar de ella: mientras quede, podría ser ese.
 */
export async function isClosedNotice(
  tx: TenantTransaction, organizationId: string, provider: PaymentProvider, providerUserId: string, resourceId: string,
): Promise<boolean> {
  const closed = await tx.paymentRetiredAccount.count({
    where: { organizationId, provider: provider.id, providerUserId, closedAt: { not: null }, accessTokenEnc: null },
  });
  if (closed === 0) return false;
  const current = await tx.paymentIntegration.count({
    where: { organizationId, provider: provider.id, providerUserId, status: 'CONNECTED' },
  });
  if (current > 0) return false;
  const recorded = await tx.payment.count({
    where: { organizationId, externalReference: `${provider.referencePrefix}:${resourceId}` },
  });
  if (recorded > 0) return false;
  const uncredited = await tx.paymentIntent.count({
    where: {
      organizationId, provider: provider.id, providerUserId, status: 'CREATED', checkoutUrl: { not: null },
      expiresAt: { gt: new Date(Date.now() - GRACE_MS) },
    },
  });
  return uncredited === 0;
}

/**
 * Ejecuta `call` con las credenciales retenidas de una cuenta. Null si no las hay o el proveedor
 * ya no las acepta (en ese caso se borran y sus avisos quedan pendientes).
 */
export async function withRetiredToken<T>(
  services: Services & { crypto: Crypto },
  organizationId: string,
  provider: PaymentProvider,
  providerUserId: string,
  call: (accessToken: string, context: ProviderContext) => Promise<T>,
): Promise<T | null> {
  const { client, crypto } = services;
  const where = { organizationId_provider_providerUserId: { organizationId, provider: provider.id, providerUserId } };
  const row = await withTenant(organizationId, (tx) => tx.paymentRetiredAccount.findUnique({ where }), client);
  if (!row?.accessTokenEnc) return null;
  const context = { organizationId, accountId: providerUserId };
  /** Renueva con la fila bloqueada: dos procesos no gastan el mismo refresh token. */
  const refresh = (usedTokenEnc: string) =>
    withTenant(organizationId, async (tx) => {
      await tx.$queryRaw`SELECT organization_id FROM payment_retired_accounts
        WHERE organization_id = ${organizationId}::uuid AND provider = ${provider.id}
          AND provider_user_id = ${providerUserId} FOR UPDATE`;
      const current = await tx.paymentRetiredAccount.findUnique({ where });
      if (!current?.accessTokenEnc) return null;
      if (current.accessTokenEnc !== usedTokenEnc) return crypto.decrypt(current.accessTokenEnc, organizationId);
      if (!current.refreshTokenEnc) throw new ProviderAuthError('Sin refresh token');
      const tokens = await provider.refresh(crypto.decrypt(current.refreshTokenEnc, organizationId));
      await tx.paymentRetiredAccount.update({
        where,
        data: {
          accessTokenEnc: crypto.encrypt(tokens.accessToken, organizationId),
          ...(tokens.refreshToken ? { refreshTokenEnc: crypto.encrypt(tokens.refreshToken, organizationId) } : {}),
          tokenExpiresAt: tokens.expiresAt,
        },
      });
      return tokens.accessToken;
    }, client);
  try {
    try {
      return await call(crypto.decrypt(row.accessTokenEnc, organizationId), context);
    } catch (error) {
      if (!(error instanceof ProviderAuthError)) throw error;
      const renewed = await refresh(row.accessTokenEnc);
      return renewed ? await call(renewed, context) : null;
    }
  } catch (error) {
    if (!(error instanceof ProviderAuthError)) throw error;
    await withTenant(organizationId, (tx) => tx.paymentRetiredAccount.update({ where, data: NO_CREDENTIALS }), client);
    return null;
  }
}
