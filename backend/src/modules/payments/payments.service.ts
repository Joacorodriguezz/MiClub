import type { Payment, PaymentMethod } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { conflict, isUniqueViolation, notFound } from '../../shared/errors/http-error';
import type { Allocation } from '../finance/allocation';
import { requireAccount } from '../people/people.service';
import { allocateOpenBalance, allocateToCharges, lockAccount } from '../finance/ledger.service';
import { isAppPayment, providerOf } from './entry';
import { closeSettledDuplicates, getIntentPayments, isSurplus } from './intent-payments';
import { audit } from '../audit/audit.service';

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
}

export interface RecordedPayment {
  payment: Payment;
  allocations: Allocation[];
  /** true si la Idempotency-Key ya tenía un pago: se devuelve ese, sin registrar otro. */
  replayed: boolean;
}

/**
 * Compara un reintento con el pago ya registrado con la misma Idempotency-Key.
 * Compara todos los datos que el cliente mandó. Si no mandó `paidAt`, no hay
 * con qué comparar (el servidor pone la hora del primer intento), así que no se
 * compara.
 */
export function samePayment(
  existing: Pick<Payment, 'accountId' | 'amountCents' | 'method' | 'externalReference' | 'paidAt' | 'notes'>,
  input: NewManualPayment,
): boolean {
  return (
    existing.accountId === input.accountId &&
    existing.amountCents === input.amountCents &&
    existing.method === input.method &&
    existing.externalReference === input.externalReference &&
    existing.notes === input.notes &&
    (input.paidAt === null || existing.paidAt.getTime() === input.paidAt.getTime())
  );
}

/**
 * Registra un pago manual (efectivo, transferencia) y lo aplica a los cargos
 * abiertos de la cuenta, de los más viejos a los más nuevos. Lo que sobra queda
 * como saldo a favor y se aplica cuando se emitan cargos nuevos.
 *
 * Con `requestId` (Idempotency-Key) es idempotente: un reintento con la misma
 * clave y los mismos datos devuelve el pago ya registrado y sus aplicaciones.
 * La misma clave con otros datos es un conflicto.
 *
 * Los pagos hechos desde la app entran por el webhook (módulo de pagos online), no acá.
 */
export async function recordManualPayment(
  tx: TenantTransaction,
  organizationId: string,
  input: NewManualPayment,
  recordedByUserId: string | null,
): Promise<RecordedPayment> {
  await requireAccount(tx, organizationId, input.accountId);
  await lockAccount(tx, input.accountId);

  // El lock de la cuenta serializa los reintentos concurrentes: el segundo ve
  // el pago del primero ya commiteado. Si la clave se usó en otra cuenta, el
  // índice único la rechaza abajo.
  if (input.requestId) {
    const existing = await tx.payment.findFirst({
      where: { organizationId, requestId: input.requestId },
      include: { allocations: { orderBy: { createdAt: 'asc' } } },
    });
    if (existing) {
      const { allocations, ...payment } = existing;
      if (!samePayment(payment, input)) {
        throw conflict(
          'La Idempotency-Key ya se usó para un pago con otros datos (cuenta, monto, método, fecha, referencia o notas)',
        );
      }
      return {
        payment,
        allocations: allocations.map((a) => ({
          paymentId: a.paymentId,
          chargeId: a.chargeId,
          amountCents: a.amountCents,
        })),
        replayed: true,
      };
    }
  }

  const { chargeId, ...data } = input;
  if (chargeId && !(await tx.charge.findFirst({ where: { organizationId, accountId: input.accountId, id: chargeId } }))) {
    throw notFound('Cargo inexistente en esta cuenta');
  }
  let payment: Payment;
  try {
    payment = await tx.payment.create({
      data: { organizationId, ...data, paidAt: data.paidAt ?? new Date(), recordedByUserId },
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw conflict('Ya se registró un pago con esta clave de operación o referencia');
    }
    throw err;
  }

  const allocations = await allocateToCharges(
    tx, organizationId, input.accountId, payment.id, chargeId ? [chargeId] : [],
  );
  return { payment, allocations, replayed: false };
}

export async function reverseManualPayment(
  tx: TenantTransaction,
  organizationId: string,
  accountId: string,
  paymentId: string,
  userId: string,
  reason: string,
) {
  await lockAccount(tx, accountId);
  const payment = await tx.payment.findFirst({
    where: { organizationId, accountId, id: paymentId },
    include: { reversal: true },
  });
  if (!payment) throw notFound('Pago inexistente');
  if (isAppPayment(payment.method)) throw conflict('Se requiere un pago manual');
  if (payment.reversal) return payment.reversal;
  const reversal = await reverse(tx, organizationId, accountId, paymentId, userId, reason);
  await closeSettledDuplicates(tx, organizationId, payment.intentId);
  return reversal;
}

/** El contraasiento: el pago queda, y lo que cubría vuelve a deberse (o se cubre con saldo a favor). */
async function reverse(
  tx: TenantTransaction, organizationId: string, accountId: string, paymentId: string, userId: string, reason: string,
  isRefund = false,
) {
  const reversal = await tx.paymentReversal.create({
    data: { organizationId, paymentId, userId, reason, isRefund },
  });
  await allocateOpenBalance(tx, organizationId, accountId);
  return reversal;
}

/**
 * El dueño registra que devolvió un cobro hecho por la app, cuando el proveedor no puede informarlo.
 * Si ya estaba revertido (o el aviso llega después) no hace nada más. Cierra sus avisos pendientes.
 */
export async function recordAppRefund(
  tx: TenantTransaction,
  organizationId: string,
  accountId: string,
  paymentId: string,
  userId: string,
  reason: string,
  /** Se devuelve porque está repetido: solo vale si los otros pagos del cobro lo siguen cubriendo. */
  repeated = false,
) {
  await lockAccount(tx, accountId);
  const payment = await tx.payment.findFirst({
    where: { organizationId, accountId, id: paymentId },
    include: { reversal: true },
  });
  if (!payment) throw notFound('Pago inexistente');
  if (!isAppPayment(payment.method)) throw conflict('Es un pago cargado por el club: se anula, no se devuelve');
  if (payment.reversal) return payment.reversal;
  if (repeated) {
    const intent = payment.intentId ? await getIntentPayments(tx, organizationId, payment.intentId) : null;
    if (!intent || !isSurplus(intent.amountCents, intent.payments, paymentId)) {
      throw conflict('El otro pago de este cobro ya no está: si devolvés este, la familia vuelve a deberlo. No lo devuelvas.');
    }
  }

  const reversal = await reverse(tx, organizationId, accountId, paymentId, userId, reason, true);
  const resourceId = payment.externalReference?.slice(payment.externalReference.indexOf(':') + 1);
  if (resourceId) {
    await tx.webhookEvent.updateMany({
      where: { organizationId, provider: providerOf(payment).provider ?? undefined, resourceId, processedAt: null },
      data: { processedAt: new Date(), outcome: 'refund-recorded' },
    });
  }
  await closeSettledDuplicates(tx, organizationId, payment.intentId);
  await audit(tx, organizationId, {
    userId, entity: 'payment', entityId: paymentId, action: 'refund-recorded',
    after: { amountCents: payment.amountCents, reason },
  });
  return reversal;
}
