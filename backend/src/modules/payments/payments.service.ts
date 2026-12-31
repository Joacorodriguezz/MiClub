import type { Payment } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { badRequest, conflict, isUniqueViolation, notFound } from '../../shared/errors/http-error';
import { flagExcess, refundedByPayment } from '../finance/advances';
import { attachAdvances, checkAmountCovers, resolveAdvances } from '../finance/advances.service';
import type { Allocation } from '../finance/allocation';
import { requireAccount } from '../people/people.service';
import { allocateOpenBalance, allocateToCharges, lockAccount } from '../finance/ledger.service';
import { isAppPayment, providerOf } from './entry';
import { carryAdvances } from './pass-advances';
import { closeSettledDuplicates, getIntentPayments, isSurplus } from './intent-payments';
import { partialRefund } from './refund-check';
import { audit } from '../audit/audit.service';
import type { NewManualPayment } from './manual-payment';
import { normalizeRequest, type PaymentRequest, sameRequest } from './request';

export type { NewManualPayment };

export interface RecordedPayment {
  payment: Payment;
  allocations: Allocation[];
  /** true si la Idempotency-Key ya tenía un pago: se devuelve ese, sin registrar otro. */
  replayed: boolean;
}

/**
 * Solo para claves anteriores a guardar el pedido (`payment_requests`): compara con lo que quedó en el pago. Si no mandó `paidAt`, no hay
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
 * abiertos de la cuenta, de los más viejos a los más nuevos. No se paga de más: un
 * importe mayor a la deuda exige decir qué cuotas se adelantan (`checkAmountCovers`).
 * Con `acceptExcess` (una transferencia que ya entró) se acepta y queda para revisar.
 *
 * Con `requestId` (Idempotency-Key) es idempotente: se guarda el pedido original y un reintento idéntico devuelve el
 * pago ya registrado y sus aplicaciones; cualquier diferencia (también el cargo prioritario o los adelantos) es un
 * conflicto. En las claves sin pedido guardado, un reintento que pide un cargo o adelantos también es un conflicto:
 * no se puede comprobar que sea el mismo, y es mejor que alguien mire la cuenta a dar por hecha una imputación.
 *
 * Los pagos hechos desde la app entran por el webhook (módulo de pagos online), no acá.
 */
export async function recordManualPayment(
  tx: TenantTransaction,
  organizationId: string,
  input: NewManualPayment,
  recordedByUserId: string | null,
  options: { acceptExcess?: boolean } = {},
): Promise<RecordedPayment> {
  await requireAccount(tx, organizationId, input.accountId);
  await lockAccount(tx, input.accountId);

  // El lock de la cuenta serializa los reintentos concurrentes: el segundo ve
  // el pago del primero ya commiteado. Si la clave se usó en otra cuenta, el
  // índice único la rechaza abajo.
  if (input.requestId) {
    const existing = await tx.payment.findFirst({
      where: { organizationId, requestId: input.requestId },
      include: { allocations: { orderBy: { createdAt: 'asc' } }, originalRequest: true },
    });
    if (existing) {
      const { allocations, originalRequest, ...payment } = existing;
      const identical = originalRequest
        ? sameRequest(originalRequest.request as unknown as PaymentRequest, normalizeRequest(input))
        : samePayment(payment, input) && !input.chargeId && !input.advance?.length;
      if (!identical) {
        throw conflict(originalRequest
          ? 'La Idempotency-Key ya se usó para un pago con otros datos (cuenta, monto, método, fecha, referencia, notas, cargo o adelantos)'
          : 'Ya se registró un pago con esta clave y no se puede comprobar que sea el mismo pedido. Revisá la cuenta antes de volver a cargarlo');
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

  const { chargeId, advance, reviewExcess, ...data } = input;
  if (reviewExcess && input.method !== 'TRANSFER') {
    throw badRequest('Solo una transferencia, que ya entró, puede dejar el resto para revisar');
  }
  const acceptExcess = options.acceptExcess || reviewExcess === true;
  if (chargeId && !(await tx.charge.findFirst({ where: { organizationId, accountId: input.accountId, id: chargeId } }))) {
    throw notFound('Cargo inexistente en esta cuenta');
  }
  const quotes = await resolveAdvances(tx, organizationId, input.accountId, advance ?? []);
  if (quotes.length > 0 || !acceptExcess) {
    await checkAmountCovers(tx, organizationId, input.accountId, input.amountCents, quotes, input.method, acceptExcess);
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

  if (input.requestId) {
    await tx.paymentRequest.create({
      data: { paymentId: payment.id, organizationId, request: { ...normalizeRequest(input) } },
    });
  }
  // Antes de aplicar: lo adelantado queda reservado.
  await attachAdvances(tx, organizationId, input.accountId, payment.id, quotes);
  const allocations = await allocateToCharges(
    tx, organizationId, input.accountId, payment.id, chargeId ? [chargeId] : [],
  );
  if (acceptExcess) await flagExcess(tx, organizationId, payment.id, 'TRANSFER_EXCESS');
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
  const passAdvances = await carryAdvances(tx, organizationId, paymentId);
  const reversal = await tx.paymentReversal.create({
    data: { organizationId, paymentId, userId, reason, isRefund },
  });
  await passAdvances();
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
  // Con la cuenta bloqueada: una parcial pudo entrar mientras se consultaba al medio de cobro.
  const partial = (await refundedByPayment(tx, organizationId, [paymentId])).get(paymentId) ?? 0n;
  if (partial > 0n) throw partialRefund(providerOf(payment).providerName ?? 'El medio de cobro', partial);
  if (repeated) {
    const intent = payment.intentId ? await getIntentPayments(tx, organizationId, payment.intentId) : null;
    const refunded = await refundedByPayment(tx, organizationId, intent?.payments.map((p) => p.id) ?? []);
    if (!intent || !isSurplus(intent.amountCents, intent.payments, paymentId, refunded)) {
      throw conflict('El otro pago de este cobro ya no lo cubre: si devolvés este, la familia vuelve a deberlo. No lo devuelvas.');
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
