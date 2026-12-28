import type { TenantTransaction } from '../../infrastructure/database/tenant';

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

/** `PAID` con algún cobro vigente; `REVERSED` si todos se revirtieron; si no hay ninguno, `PENDING`. */
export const intentState = (payments: readonly { reversal: unknown }[]): 'PENDING' | 'PAID' | 'REVERSED' =>
  payments.length === 0 ? 'PENDING' : payments.some((p) => !p.reversal) ? 'PAID' : 'REVERSED';
