import type { PrismaClient } from '@prisma/client';
import { createCrypto, type Crypto } from '../infrastructure/crypto/crypto';
import type { PaymentProvider } from '../infrastructure/payments/provider';
import { createPaymentProviders } from '../infrastructure/payments/registry';
import { createAiProvider } from '../modules/ai/config';
import type { AiProvider } from '../modules/ai/provider';

/** Dependencias externas. Cada una puede faltar: su función se apaga y el resto sigue. */
export interface Services {
  client: PrismaClient;
  crypto: Crypto | null;
  /** Medio de cobro predeterminado. */
  payments: PaymentProvider | null;
  /** Los demás medios que un club puede conectar. */
  otherPayments?: readonly PaymentProvider[];
  ai: AiProvider | null;
  /** URL pública del frontend, sin barra final. */
  frontendUrl: string;
  /** Avisa al worker que hay trabajo, para no esperar el próximo sondeo. */
  wakeWorker: () => void;
}

/** Arma las dependencias desde el entorno. Una clave de cifrado inválida corta el arranque. */
export function createServices(client: PrismaClient, env: NodeJS.ProcessEnv = process.env): Services {
  const frontendUrl = (env.FRONTEND_URL?.trim() || 'http://localhost:5173').replace(/\/+$/, '');
  const crypto = createCrypto(env.APP_ENCRYPTION_KEY, env.APP_ENCRYPTION_KEY_PREVIOUS);
  // Sin clave de cifrado no se pueden guardar los tokens del club: no hay cobro online.
  const [payments = null, ...otherPayments] = crypto ? createPaymentProviders(env, frontendUrl, { client, crypto }) : [];
  return {
    client,
    crypto,
    payments,
    otherPayments,
    ai: createAiProvider(env),
    frontendUrl,
    wakeWorker: () => undefined,
  };
}
