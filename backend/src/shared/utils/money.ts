import { badRequest } from '../errors/http-error';
import { fieldError } from '../validation/labels';

/**
 * Montos de dinero: siempre enteros en centavos (`bigint`), nunca float.
 * En JSON viajan como número entero de centavos.
 */
export const CURRENCY = 'ARS';

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** Valida un monto recibido por la API: entero positivo de centavos. */
export function parseAmountCents(value: unknown, field = 'amountCents'): bigint {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw badRequest(fieldError(field, 'no es válido'));
  if (value <= 0) throw badRequest(fieldError(field, 'tiene que ser mayor que cero'));
  return BigInt(value);
}

/** Convierte centavos a número para JSON. Falla si se pierde precisión. */
export function centsToNumber(value: bigint): number {
  if (value > MAX_SAFE || value < -MAX_SAFE) {
    throw new Error('Monto fuera del rango representable en JSON');
  }
  return Number(value);
}
