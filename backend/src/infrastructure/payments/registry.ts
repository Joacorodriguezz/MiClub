import type { PrismaClient } from '@prisma/client';
import { isDemoMode } from '../../config/demoMode';
import { isProductionLike } from '../../config/environment';
import type { Crypto } from '../crypto/crypto';
import { createFakePayments } from './fake';
import { createMercadoPago } from './mercadopago';
import type { PaymentProvider } from './provider';

/**
 * Medios de cobro que este ambiente puede ofrecer, según sus variables. El primero es el
 * predeterminado. Sumar un proveedor es agregar su fábrica acá y su identidad en `info.ts`.
 */
export function createPaymentProviders(
  env: NodeJS.ProcessEnv,
  frontendUrl: string,
  deps: { client?: PrismaClient; crypto?: Crypto | null } = {},
): PaymentProvider[] {
  // El simulado reemplaza a todos: en local y en la demo no se habla con nadie. Fuera de ahí no
  // existe, aunque alguien lo pida: acreditaría plata que no entró (misma regla que `demoMode`).
  if (env.PAYMENTS_PROVIDER?.trim().toLowerCase() === 'fake') {
    return !isProductionLike(env) || isDemoMode(env) ? [createFakePayments(frontendUrl, deps)] : [];
  }
  // La vuelta de la autorización es la misma pantalla para todos: el `state` dice de quién es.
  const connectReturnUrl = `${frontendUrl}/mercado-pago/conectar`;
  return [createMercadoPago(env, connectReturnUrl)].filter((p): p is PaymentProvider => p !== null);
}
