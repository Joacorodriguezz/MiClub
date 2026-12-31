import { slotKey } from '../finance/advance-slot';
import type { NewManualPayment } from './manual-payment';

/**
 * El pedido original de un pago cargado con Idempotency-Key, normalizado. Se guarda tal cual: no se deduce de las
 * aplicaciones, que cambian con el tiempo.
 */
export interface PaymentRequest {
  accountId: string;
  amountCents: string;
  method: string;
  paidAt: string | null;
  externalReference: string | null;
  notes: string | null;
  chargeId: string | null;
  advance: string[];
  reviewExcess: boolean;
}

export const normalizeRequest = (input: NewManualPayment): PaymentRequest => ({
  accountId: input.accountId.toLowerCase(),
  amountCents: input.amountCents.toString(),
  method: input.method,
  paidAt: input.paidAt?.toISOString() ?? null,
  externalReference: input.externalReference,
  notes: input.notes,
  chargeId: input.chargeId?.toLowerCase() ?? null,
  advance: (input.advance ?? []).map((a) => slotKey(a).toLowerCase()).sort(),
  reviewExcess: input.reviewExcess === true,
});

const FIELDS = [
  'accountId', 'amountCents', 'method', 'paidAt', 'externalReference', 'notes', 'chargeId', 'advance', 'reviewExcess',
] as const satisfies readonly (keyof PaymentRequest)[];

/** Campo por campo: el orden de las claves de lo que vuelve de la base no importa. */
export const sameRequest = (stored: PaymentRequest, incoming: PaymentRequest) =>
  FIELDS.every((field) => JSON.stringify(stored[field]) === JSON.stringify(incoming[field]));
