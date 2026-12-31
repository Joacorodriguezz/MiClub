import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { audit } from '../audit/audit.service';
import { listAdvances, refundedByPayment } from './advances';

/**
 * El medio de cobro devolvió una parte de un pago (`refundedCents` es el total devuelto). Esa plata deja de estar
 * disponible; los adelantos que ya no quedan cubiertos se liberan del último mes al primero y el pago queda para
 * revisar. Lo que ya se había aplicado a cuotas se ajusta a mano. Repetir el aviso no hace nada.
 *
 * Devuelve si registró algo nuevo. El reparto de lo que haya quedado libre lo hace quien llama.
 */
export async function registerRefund(
  tx: TenantTransaction,
  organizationId: string,
  paymentId: string,
  refundedCents: bigint,
): Promise<boolean> {
  const known = (await refundedByPayment(tx, organizationId, [paymentId])).get(paymentId) ?? 0n;
  if (refundedCents <= known) return false;
  await tx.paymentRefund.create({ data: { organizationId, paymentId, amountCents: refundedCents - known } });

  const payment = await tx.payment.findFirstOrThrow({
    where: { organizationId, id: paymentId },
    select: { amountCents: true, allocations: { select: { amountCents: true } } },
  });
  const free = payment.amountCents - refundedCents - payment.allocations.reduce((acc, a) => acc + a.amountCents, 0n);
  const advances = (await listAdvances(tx, organizationId, { paymentId })).filter((a) => a.heldCents > 0n);
  let held = advances.reduce((acc, a) => acc + a.heldCents, 0n);
  for (const advance of advances.reverse()) {
    if (held <= free) break;
    await tx.paymentAdvanceRelease.create({
      data: { organizationId, advanceId: advance.id, userId: null, reason: 'Devolución parcial del medio de cobro' },
    });
    held -= advance.heldCents;
  }

  // Una sola revisión por pago: si ya había una (o se había resuelto), vuelve a quedar pendiente.
  const reopened = await tx.paymentReview.updateMany({
    where: { organizationId, paymentId }, data: { resolvedAt: null, resolvedByUserId: null, resolution: null },
  });
  if (reopened.count === 0) {
    await tx.paymentReview.create({ data: { organizationId, paymentId, reason: 'PARTIAL_REFUND', excessCents: refundedCents } });
  }
  await audit(tx, organizationId, {
    userId: null, entity: 'payment', entityId: paymentId, action: 'provider-partial-refund', after: { refundedCents },
  });
  return true;
}
