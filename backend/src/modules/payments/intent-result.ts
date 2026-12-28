import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { appMethodFor, providerOf } from './entry';
import { receiptCredit, receiptLines } from './receipt';

/**
 * Cómo terminó un pago iniciado online (una intención) y su recibo si ya se acreditó. Lo que diga la dirección de
 * vuelta del proveedor no cuenta: solo está pago lo que ya entró al ledger. Null si no es de esa cuenta.
 *
 * La intención no guarda con qué pago se cumplió. Si está paga, su pago es uno de los que el sistema registró en esa
 * cuenta, por ese medio, después de iniciarla: con uno solo, es ese; con dos o más (se devolvió y se pagó de nuevo, o la
 * misma cuota se pagó dos veces) no se puede saber cuál, y se informa que se pagó sin atribuirle un recibo.
 */
export async function getIntentResult(tx: TenantTransaction, organizationId: string, accountId: string, intentId: string) {
  const intent = await tx.paymentIntent.findFirst({
    where: { organizationId, accountId, id: intentId }, select: { status: true, createdAt: true, provider: true },
  });
  if (!intent) return null;
  if (intent.status !== 'PAID') return { status: 'PENDING' as const, receipt: null };
  const candidates = await tx.payment.findMany({
    where: {
      organizationId, accountId, recordedByUserId: null, method: appMethodFor(intent.provider), createdAt: { gte: intent.createdAt },
    },
    take: 2,
    select: {
      id: true, amountCents: true, method: true, provider: true, paidAt: true, externalReference: true,
      reversal: { select: { reason: true } },
      allocations: { orderBy: { createdAt: 'asc' }, select: { chargeId: true, amountCents: true, charge: { select: { concept: true } } } },
    },
  });
  const [payment, another] = candidates;
  if (!payment || another) return { status: 'PAID' as const, receipt: null };
  const { allocations, ...rest } = payment;
  const applied = receiptLines(allocations);
  return { status: 'PAID' as const, receipt: { ...rest, ...providerOf(payment), applied, creditCents: receiptCredit(payment, applied) } };
}
