import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { appMethodFor, providerOf } from './entry';
import { receiptCredit, receiptLines } from './receipt';

/**
 * Cómo terminó un pago iniciado online (una intención) y su recibo si ya se acreditó. Lo que diga la dirección de
 * vuelta del proveedor no cuenta: solo está pago lo que ya entró al ledger. Null si no es de esa cuenta.
 *
 * La intención no guarda con qué pago se cumplió: es el que registró el sistema (nadie del club) después de iniciarla,
 * con el
 * mismo proveedor, aplicado a alguna de sus cuotas.
 */
export async function getIntentResult(tx: TenantTransaction, organizationId: string, accountId: string, intentId: string) {
  const intent = await tx.paymentIntent.findFirst({
    where: { organizationId, accountId, id: intentId }, select: { status: true, createdAt: true, chargeIds: true, provider: true },
  });
  if (!intent) return null;
  if (intent.status !== 'PAID') return { status: 'PENDING' as const, receipt: null };
  const payment = await tx.payment.findFirst({
    where: {
      organizationId, accountId, recordedByUserId: null, method: appMethodFor(intent.provider), createdAt: { gte: intent.createdAt },
      allocations: { some: { chargeId: { in: intent.chargeIds } } },
    },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true, amountCents: true, method: true, provider: true, paidAt: true, externalReference: true,
      reversal: { select: { reason: true } },
      allocations: { orderBy: { createdAt: 'asc' }, select: { chargeId: true, amountCents: true, charge: { select: { concept: true } } } },
    },
  });
  if (!payment) return { status: 'PAID' as const, receipt: null };
  const { allocations, ...rest } = payment;
  const applied = receiptLines(allocations);
  return { status: 'PAID' as const, receipt: { ...rest, ...providerOf(payment), applied, creditCents: receiptCredit(payment, applied) } };
}
