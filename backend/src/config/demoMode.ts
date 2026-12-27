import { isProductionLike } from './environment';

/**
 * Modo demo: una nube con datos INVENTADOS para la muestra. Es explícito y pide las tres cosas:
 *
 *   NODE_ENV=staging  MAIL_TRANSPORT=outbox  PAYMENTS_PROVIDER=fake
 *
 * No relaja nada más: `staging` sigue contando como producción (cookies Secure, secretos fuertes,
 * CORS obligatorio). `production` nunca es modo demo. La base tiene que ser una solo para la demo.
 */
export function isDemoMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV?.trim().toLowerCase() === 'staging'
    && env.MAIL_TRANSPORT?.trim().toLowerCase() === 'outbox'
    && env.PAYMENTS_PROVIDER?.trim().toLowerCase() === 'fake';
}

/** Para los procesos sin servidor HTTP (jobs): el cobro simulado solo en desarrollo, test o modo demo. */
export function assertPaymentsAllowed(env: NodeJS.ProcessEnv = process.env): void {
  if (env.PAYMENTS_PROVIDER?.trim().toLowerCase() === 'fake' && isProductionLike(env) && !isDemoMode(env)) {
    throw new Error('PAYMENTS_PROVIDER=fake no puede usarse en producci�n.');
  }
}
