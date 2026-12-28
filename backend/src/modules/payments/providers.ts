import type { Services } from '../../config/services';
import type { Crypto } from '../../infrastructure/crypto/crypto';
import { MERCADO_PAGO } from '../../infrastructure/payments/info';
import { type PaymentProvider } from '../../infrastructure/payments/provider';
import { HttpError, notFound } from '../../shared/errors/http-error';

// Qué proveedores hay en este ambiente y cómo se nombran.

export type OnlineServices = Services & { crypto: Crypto; payments: PaymentProvider };

export function requireOnline(services: Services): OnlineServices {
  if (!services.crypto || !services.payments) {
    throw new HttpError(503, 'El cobro online no está configurado en este ambiente');
  }
  return services as OnlineServices;
}

export const providersOf = (services: Services): PaymentProvider[] =>
  services.crypto && services.payments ? [services.payments, ...(services.otherPayments ?? [])] : [];

export const providerById = (services: Services, id: string) => providersOf(services).find((p) => p.id === id);

export function requireProvider(services: Services, id: string): PaymentProvider {
  requireOnline(services);
  const provider = providerById(services, id);
  if (!provider) throw notFound('Ese medio de cobro no está disponible');
  return provider;
}

/**
 * El proveedor de las rutas `/mercado-pago`, anteriores a ADR 0003: Mercado Pago, o el
 * predeterminado del ambiente si no está (el simulado en local).
 */
export const legacyProvider = (services: Services): PaymentProvider | undefined =>
  providerById(services, MERCADO_PAGO.id) ?? providersOf(services)[0];

export const legacyProviderId = (services: Services) => legacyProvider(services)?.id ?? MERCADO_PAGO.id;
