import type { ProviderInfo } from './provider';

/**
 * Identidad de cada proveedor conocido. Está aparte de los adaptadores porque el nombre de un
 * cobro histórico se muestra aunque este ambiente no tenga las credenciales de ese proveedor.
 */
export const MERCADO_PAGO: ProviderInfo = {
  id: 'mercado_pago', displayName: 'Mercado Pago', referencePrefix: 'mp', webhookSlug: 'mercado-pago',
};

export const SIMULATED: ProviderInfo = {
  id: 'simulated', displayName: 'Pago simulado', referencePrefix: 'sim', webhookSlug: 'simulated',
};

export const KNOWN_PROVIDERS: readonly ProviderInfo[] = [MERCADO_PAGO, SIMULATED];

export const providerName = (id: string): string =>
  KNOWN_PROVIDERS.find((p) => p.id === id)?.displayName ?? id;
