import type { PaymentMethod } from '@prisma/client';
import { MERCADO_PAGO, providerName } from '../../infrastructure/payments/info';

/**
 * Por dónde entró un pago: desde la app con un proveedor (MERCADO_PAGO u ONLINE) o cargado por
 * el club (efectivo, transferencia, otro). Todo lo que distingue unos de otros pasa por acá.
 */
export const isAppPayment = (method: PaymentMethod): boolean => method === 'MERCADO_PAGO' || method === 'ONLINE';

export const appMethodFor = (providerId: string): PaymentMethod =>
  providerId === MERCADO_PAGO.id ? 'MERCADO_PAGO' : 'ONLINE';

export function providerOf(payment: { method: PaymentMethod; provider: string | null }) {
  // Los cobros de Mercado Pago anteriores a ADR 0003 no guardaron el proveedor.
  const provider = payment.provider ?? (payment.method === 'MERCADO_PAGO' ? MERCADO_PAGO.id : null);
  return { provider, providerName: provider && providerName(provider) };
}
