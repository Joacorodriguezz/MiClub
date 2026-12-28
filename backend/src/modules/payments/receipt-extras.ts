import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { listAdvances } from '../finance/advances';
import { receiptCredit } from './receipt';

/**
 * Lo que un recibo tiene que saber además de las aplicaciones: lo reservado para cuotas adelantadas (no está «a favor»:
 * tiene mes), lo devuelto, y lo que el precio congelado dejó sin cobrar.
 */
export async function receiptExtras(tx: TenantTransaction, organizationId: string, paymentId: string) {
  const advances = await listAdvances(tx, organizationId, { paymentId });
  const { _sum } = await tx.paymentRefund.aggregate({ where: { organizationId, paymentId }, _sum: { amountCents: true } });
  return { advances, refundedCents: _sum.amountCents ?? 0n };
}

/** Lo que queda a favor de un pago, descontados también lo reservado y lo devuelto. */
export function freeCredit(
  payment: { amountCents: bigint; reversal: unknown },
  applied: readonly { amountCents: bigint }[],
  { advances, refundedCents }: { advances: readonly { heldCents: bigint }[]; refundedCents: bigint },
) {
  const credit = receiptCredit(payment, [
    ...applied, ...advances.map((a) => ({ amountCents: a.heldCents })), { amountCents: payment.reversal ? 0n : refundedCents },
  ]);
  return credit > 0n ? credit : 0n;
}

/** Bonificaciones por precio congelado de un pago. Solo para el personal: el socio no lee de qué adelanto salió cada ajuste. */
export async function priceFreezeBonuses(tx: TenantTransaction, organizationId: string, paymentId: string) {
  const freezes = await tx.chargeAdjustment.groupBy({
    by: ['chargeId'], where: { organizationId, advance: { paymentId } }, _sum: { amountCents: true },
  });
  const concepts = new Map((await tx.charge.findMany({
    where: { organizationId, id: { in: freezes.map((f) => f.chargeId) } }, select: { id: true, concept: true },
  })).map((c) => [c.id, c.concept]));
  return freezes.filter((f) => (f._sum.amountCents ?? 0n) > 0n).map((f) => ({
    chargeId: f.chargeId, concept: concepts.get(f.chargeId)!, reason: 'Precio congelado por pago adelantado',
    amountCents: f._sum.amountCents!,
  }));
}
