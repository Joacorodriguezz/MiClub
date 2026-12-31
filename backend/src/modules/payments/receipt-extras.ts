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

/**
 * Bonificaciones por precio congelado de varios pagos. Como club: el socio no lee de qué adelanto salió cada ajuste, así
 * que quien llama ya comprobó que esos pagos son suyos.
 */
export async function bonusesByPayment(tx: TenantTransaction, organizationId: string, paymentIds: string[]) {
  const freezes = await tx.chargeAdjustment.findMany({
    where: { organizationId, advance: { paymentId: { in: paymentIds } } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { chargeId: true, amountCents: true, advance: { select: { paymentId: true } }, charge: { select: { concept: true } } },
  });
  const byPayment = new Map<string, Map<string, { chargeId: string; concept: string; reason: string; amountCents: bigint }>>();
  for (const f of freezes) {
    const paymentId = f.advance!.paymentId;
    const charges = byPayment.get(paymentId) ?? new Map();
    byPayment.set(paymentId, charges);
    const before = charges.get(f.chargeId)?.amountCents ?? 0n;
    charges.set(f.chargeId, {
      chargeId: f.chargeId, concept: f.charge.concept, reason: 'Precio congelado por pago adelantado', amountCents: before + f.amountCents,
    });
  }
  // Un contraasiento deja la bonificación en cero: ya no se cuenta.
  return new Map([...byPayment].map(([id, charges]) => [id, [...charges.values()].filter((b) => b.amountCents > 0n)]));
}

export const priceFreezeBonuses = async (tx: TenantTransaction, organizationId: string, paymentId: string) =>
  (await bonusesByPayment(tx, organizationId, [paymentId])).get(paymentId) ?? [];
