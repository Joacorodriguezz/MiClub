import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { audit } from '../audit/audit.service';
import { listAdvances, refundedByPayment } from './advances';
import { PARTIAL_REFUND_RELEASE, passAdvances } from '../payments/pass-advances';
import { unapply } from './unapply';

/**
 * El medio de cobro devolvió una parte de un pago (`refundedCents` es el total devuelto). Esa plata deja de estar
 * disponible; los adelantos que ya no quedan cubiertos se liberan del último mes al primero y el pago queda para
 * revisar. Si lo devuelto supera lo que el pago tenía libre, deja de cubrir lo que había pagado (`unapply`): el reparto
 * lo vuelve a cubrir con saldo a favor y, si no hay, queda como deuda. Repetir el aviso no hace nada.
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
      data: { organizationId, advanceId: advance.id, userId: null, reason: PARTIAL_REFUND_RELEASE },
    });
    held -= advance.heldCents;
  }

  // Lo que se devolvió de más respecto de lo libre ya estaba aplicado: deja de cubrirlo.
  await unapply(tx, organizationId, paymentId, -free);
  // Devuelto entero en partes: el beneficio pasa a otro pago del cobro, como en una devolución de una sola vez.
  if (refundedCents >= payment.amountCents) await passAdvances(tx, organizationId, paymentId);

  // Una sola revisión por pago: si ya había una (o se había resuelto), vuelve a quedar pendiente.
  // Un faltante o una suba que ya se había resuelto no vuelve con la reapertura: lo nuevo es la devolución.
  const resolved = { organizationId, paymentId, resolvedAt: { not: null } };
  await tx.paymentReview.updateMany({ where: resolved, data: { lostCents: 0n } });
  await tx.paymentReview.updateMany({
    where: { ...resolved, reason: { in: ['ADVANCE_SHORT', 'PRICE_UNCONFIRMED'] } },
    data: { reason: 'PARTIAL_REFUND', excessCents: refundedCents },
  });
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
