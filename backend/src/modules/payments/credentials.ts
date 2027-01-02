import type { Services } from '../../config/services';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { type PaymentProvider, ProviderAuthError, ProviderError } from '../../infrastructure/payments/provider';
import type { Crypto } from '../../infrastructure/crypto/crypto';

/** Más que el tiempo máximo de una respuesta del proveedor: un token ya rotado no se puede perder. */
const REFRESH_TIMEOUT_MS = 30_000;

/** El turno para cambiar las credenciales de una cuenta, hasta que termine la transacción. No espera: false si está tomado. */
export async function tryLockCredentials(tx: TenantTransaction, organizationId: string, provider: string, account: string): Promise<boolean> {
  const [lock] = await tx.$queryRaw<{ taken: boolean }[]>`
    SELECT pg_try_advisory_xact_lock(hashtextextended(${`token:${organizationId}:${provider}:${account}`}, 0)) AS taken`;
  return lock?.taken ?? false;
}

/**
 * Renueva el acceso de **esa** cuenta (conectada o retenida). Un lock propio hace que dos procesos
 * no gasten el mismo refresh token, sin bloquear la fila mientras responde el proveedor: el club
 * puede cambiar de cuenta en el medio y lo renovado se guarda donde haya quedado la anterior.
 * Nadie espera el lock, porque cada espera ocupa una conexión del pool: si otro ya está renovando
 * se usa el token vigente, y si venció o fue rechazado se falla para reintentar.
 * Null si de esa cuenta no hay credenciales.
 */
export function refreshCredentials(
  services: Services & { crypto: Crypto },
  organizationId: string,
  provider: PaymentProvider,
  account: string,
  usedTokenEnc: string,
  rejected = false,
): Promise<string | null> {
  const { client, crypto } = services;
  const key = { organizationId, provider: provider.id, providerUserId: account };
  return withTenant(organizationId, async (tx) => {
    const locked = await tryLockCredentials(tx, organizationId, provider.id, account);
    const source = await tx.paymentIntegration.findFirst({ where: { ...key, status: 'CONNECTED' } })
      ?? await tx.paymentRetiredAccount.findFirst({ where: { ...key, accessTokenEnc: { not: null } } });
    if (!source?.accessTokenEnc) return null;
    if (source.accessTokenEnc !== usedTokenEnc) return crypto.decrypt(source.accessTokenEnc, organizationId);
    if (!locked) {
      if (!rejected && source.tokenExpiresAt && source.tokenExpiresAt.getTime() > Date.now()) {
        return crypto.decrypt(source.accessTokenEnc, organizationId);
      }
      throw new ProviderError('Se está renovando el acceso a la cuenta. Probá de nuevo');
    }
    if (!source.refreshTokenEnc) throw new ProviderAuthError('Sin refresh token');
    const tokens = await provider.refresh(crypto.decrypt(source.refreshTokenEnc, organizationId));
    const data = {
      accessTokenEnc: crypto.encrypt(tokens.accessToken, organizationId),
      ...(tokens.refreshToken ? { refreshTokenEnc: crypto.encrypt(tokens.refreshToken, organizationId) } : {}),
      tokenExpiresAt: tokens.expiresAt,
    };
    // Primero la conexión (espera a un cambio de cuenta en curso) y después la copia retenida.
    const where = { ...key, accessTokenEnc: usedTokenEnc };
    await tx.paymentIntegration.updateMany({ where, data });
    await tx.paymentRetiredAccount.updateMany({ where, data });
    return tokens.accessToken;
  }, client, { timeoutMs: REFRESH_TIMEOUT_MS });
}
