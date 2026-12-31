import type { PaymentMethod } from '@prisma/client';
import type { AdvanceSlot } from '../finance/advance-slot';

/** Lo que alguien del club carga al registrar un pago a mano. */
export interface NewManualPayment {
  requestId?: string;
  accountId: string;
  amountCents: bigint;
  method: Exclude<PaymentMethod, 'MERCADO_PAGO' | 'ONLINE'>;
  /** `null` si el cliente no mandó `paidAt`: se usa la hora del servidor al crear. */
  paidAt: Date | null;
  externalReference: string | null;
  notes: string | null;
  /** Cargo a cancelar primero. Lo que sobre se aplica del más viejo al más nuevo. */
  chargeId?: string;
  /** Cuotas futuras que este pago adelanta. */
  advance?: AdvanceSlot[];
  /** Solo transferencias: la plata ya entró y lo que sobre queda para revisar. */
  reviewExcess?: boolean;
}
