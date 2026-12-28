import { withTenant } from '../../infrastructure/database/tenant';
import { type PaymentProvider, ProviderAuthError, type ProviderContext } from '../../infrastructure/payments/provider';
import { disconnectAccount } from './connection.service';
import { refreshCredentials } from './credentials';
import { needsRefresh } from './decisions';
import { type OnlineServices } from './providers';

// Usar el acceso de la cuenta conectada: renovarlo y revocar la conexión si el proveedor lo rechaza.

/**
 * Ejecuta `call` con el token de la cuenta conectada del club en ese proveedor. Con `account`, solo
 * si sigue siendo esa: una operación empezada con una cuenta nunca termina con otra. El acceso se
 * renueva si está por vencer; si lo rechazan, se renueva una vez y si tampoco sirve la conexión
 * queda revocada. Devuelve null cuando el club no tiene conectada esa cuenta.
 */
export async function withAccessToken<T>(
  services: OnlineServices,
  organizationId: string,
  provider: PaymentProvider,
  call: (accessToken: string, context: ProviderContext) => Promise<T>,
  account?: string,
): Promise<T | null> {
  const { client, crypto } = services;
  const integration = await withTenant(organizationId, (tx) => tx.paymentIntegration.findFirst({
    where: { organizationId, provider: provider.id, status: 'CONNECTED', ...(account ? { providerUserId: account } : {}) },
  }), client);
  if (!integration) return null;
  const consulted = integration.providerUserId;
  const open = () => crypto.decrypt(integration.accessTokenEnc, organizationId);
  const refresh = (rejected = false) =>
    refreshCredentials(services, organizationId, provider, consulted, integration.accessTokenEnc, rejected);
  const context = { organizationId, accountId: consulted };
  try {
    let token: string | null = open();
    if (needsRefresh(integration.tokenExpiresAt, new Date(), provider.refreshBeforeMs) && integration.refreshTokenEnc) {
      token = await refresh().catch((error: unknown) => {
        // Si todavía no venció, un tropiezo al renovar no corta el cobro.
        if (integration.tokenExpiresAt.getTime() > Date.now()) return open();
        throw error;
      });
    }
    if (!token) return null;
    try {
      return await call(token, context);
    } catch (error) {
      if (!(error instanceof ProviderAuthError)) throw error;
      const renewed = await refresh(true);
      return renewed ? await call(renewed, context) : null;
    }
  } catch (error) {
    if (!(error instanceof ProviderAuthError)) throw error;
    await withTenant(organizationId, (tx) => disconnectAccount(tx, organizationId, provider.id, null, false, consulted), client);
    return null;
  }
}
