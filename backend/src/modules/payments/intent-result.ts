import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { providerOf } from './entry';
import { getIntentPayments } from './intent-payments';
import { memberAdvance } from './public-view';
import { receiptLines } from './receipt';
import { freeCredit, priceFreezeBonuses, receiptExtras } from './receipt-extras';

/**
 * Cómo terminó un pago iniciado online (una intención) y su recibo. Lo que diga la dirección de vuelta del proveedor no
 * cuenta: solo está pago lo que ya entró al ledger. Null si no es de esa cuenta.
 *
 * `accountId` es la cuenta que quien llama ya comprobó que la persona puede ver: una intención de otra no se informa.
 * Va con la transacción del personal, porque el rol del socio no puede leer de qué intención salió un pago.
 */
export async function getIntentResult(tx: TenantTransaction, organizationId: string, accountId: string, intentId: string) {
  const found = await getIntentPayments(tx, organizationId, intentId);
  if (!found || found.accountId !== accountId) return null;
  // Si se cobró dos veces, el que sigue en pie. Si se devolvieron todos, el último, que dice por qué.
  const payment = found.payments.find((p) => !p.reversal) ?? found.payments.at(-1);
  if (!payment) {
    // Los pagos anteriores a guardar el vínculo: se sabe que se pagó, pero no con cuál.
    const intent = await tx.paymentIntent.findFirst({ where: { organizationId, accountId, id: intentId }, select: { status: true } });
    return { status: intent?.status === 'PAID' ? 'PAID' as const : 'PENDING' as const, receipt: null };
  }
  const allocations = await tx.paymentAllocation.findMany({
    where: { organizationId, paymentId: payment.id }, orderBy: { createdAt: 'asc' },
    select: { chargeId: true, amountCents: true, charge: { select: { concept: true } } },
  });
  const applied = receiptLines(allocations);
  const extras = await receiptExtras(tx, organizationId, payment.id);
  return {
    status: found.state,
    receipt: {
      ...payment, reversal: payment.reversal && { reason: payment.reversal.reason },
      ...providerOf(payment), applied, creditCents: freeCredit(payment, applied, extras),
      advances: extras.advances.map(memberAdvance), refundedCents: extras.refundedCents,
      bonuses: await priceFreezeBonuses(tx, organizationId, payment.id),
    },
  };
}
