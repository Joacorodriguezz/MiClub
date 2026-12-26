import type { PrismaClient } from '@prisma/client';
import { createCrypto, type Crypto } from '../infrastructure/crypto/crypto';
import { createFakePayments } from '../infrastructure/payments/fake';
import { createMercadoPago } from '../infrastructure/payments/mercadopago';
import type { PaymentProvider } from '../infrastructure/payments/provider';
import { createClaudeProvider } from '../modules/ai/claude';
import type { AiProvider } from '../modules/ai/provider';

/** Dependencias externas. Cada una puede faltar: su función se apaga y el resto sigue. */
export interface Services {
  client: PrismaClient;
  crypto: Crypto | null;
  payments: PaymentProvider | null;
  ai: AiProvider | null;
  /** URL pública del frontend, sin barra final. */
  frontendUrl: string;
  /** Avisa al worker que hay trabajo, para no esperar el próximo sondeo. */
  wakeWorker: () => void;
}

/** Arma las dependencias desde el entorno. Una clave de cifrado inválida corta el arranque. */
export function createServices(client: PrismaClient, env: NodeJS.ProcessEnv = process.env): Services {
  const frontendUrl = (env.FRONTEND_URL?.trim() || 'http://localhost:5173').replace(/\/+$/, '');
  const crypto = createCrypto(env.APP_ENCRYPTION_KEY);
  return {
    client,
    crypto,
    // Sin clave de cifrado no se pueden guardar los tokens del club: no hay cobro online.
    payments: !crypto ? null : env.PAYMENTS_PROVIDER?.trim().toLowerCase() === 'fake'
      ? createFakePayments(frontendUrl)
      : createMercadoPago(env, `${frontendUrl}/mercado-pago/conectar`),
    ai: createClaudeProvider(env),
    frontendUrl,
    wakeWorker: () => undefined,
  };
}
