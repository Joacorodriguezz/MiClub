import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { refundedByPayment } from '../finance/advances';

/**
 * Los cobros que salieron de una intención, incluidos los duplicados y los revertidos. Los
 * anteriores a guardar el vínculo no aparecen. Null si la intención no es de este club; quien
 * llama comprueba además que la persona pueda ver esa cuenta (`accountId`).
 */
export async function getIntentPayments(tx: TenantTransaction, organizationId: string, intentId: string) {
  const intent = await tx.paymentIntent.findFirst({
    where: { organizationId, id: intentId },
    select: { id: true, accountId: true, status: true, amountCents: true },
  });
  if (!intent) return null;
  const payments = await tx.payment.findMany({
    where: { organizationId, intentId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true, amountCents: true, method: true, provider: true, paidAt: true, externalReference: true,
      reversal: { select: { reason: true, createdAt: true, isRefund: true } },
    },
  });
  return { intentId, accountId: intent.accountId, amountCents: intent.amountCents, state: intentState(payments), payments };
}

type CobroPayment = { id: string; amountCents: bigint; reversal: unknown };

/**
 * Los OTROS pagos vigentes alcanzan para cubrir el cobro: este está de más y se puede devolver sin dejar deuda. De cada
 * uno cuenta lo que no se devolvió en parte (`refunded`).
 */
export const isSurplus = (
  intentAmountCents: bigint, payments: readonly CobroPayment[], paymentId: string, refunded: ReadonlyMap<string, bigint>,
): boolean => payments.filter((p) => p.id !== paymentId && !p.reversal)
  .reduce((sum, p) => sum + p.amountCents - (refunded.get(p.id) ?? 0n), 0n) >= intentAmountCents;

/** El pago del cobro que corresponde a un número del proveedor (la referencia lleva un prefijo). */
export const byResourceId = <T extends { externalReference: string | null }>(payments: readonly T[], resourceId: string) =>
  payments.find((p) => p.externalReference?.slice(p.externalReference.indexOf(':') + 1) === resourceId);

/**
 * Después de revertir un pago, en la misma transacción y con la cuenta bloqueada: los avisos de pago repetido del cobro
 * que ya no tienen un pago de más se cierran, para que nadie devuelva el que quedó.
 */
export async function closeSettledDuplicates(tx: TenantTransaction, organizationId: string, intentId: string | null) {
  if (!intentId) return;
  const notices = await tx.webhookEvent.findMany({
    where: { organizationId, intentId, outcome: 'duplicate', processedAt: null }, select: { id: true, resourceId: true },
  });
  if (notices.length === 0) return;
  const intent = await tx.paymentIntent.findFirstOrThrow({ where: { organizationId, id: intentId }, select: { amountCents: true } });
  const payments = await tx.payment.findMany({
    where: { organizationId, intentId }, select: { id: true, amountCents: true, externalReference: true, reversal: { select: { paymentId: true } } },
  });
  const refunded = await refundedByPayment(tx, organizationId, payments.map((p) => p.id));
  const settled = notices.filter(({ resourceId }) => {
    const payment = byResourceId(payments, resourceId);
    return !payment || payment.reversal || !isSurplus(intent.amountCents, payments, payment.id, refunded);
  });
  if (settled.length === 0) return;
  await tx.webhookEvent.updateMany({
    where: { organizationId, id: { in: settled.map((n) => n.id) }, processedAt: null },
    data: { processedAt: new Date(), outcome: 'settled' },
  });
}

/** `PAID` con algún cobro vigente; `REVERSED` si todos se revirtieron; si no hay ninguno, `PENDING`. */
export const intentState = (payments: readonly { reversal: unknown }[]): 'PENDING' | 'PAID' | 'REVERSED' =>
  payments.length === 0 ? 'PENDING' : payments.some((p) => !p.reversal) ? 'PAID' : 'REVERSED';
