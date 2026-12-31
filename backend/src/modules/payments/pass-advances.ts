import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { heldByPayment, listAdvances, refundedByPayment } from '../finance/advances';
import { applyPriceFreeze } from '../finance/price-freeze';
import { unapply } from '../finance/unapply';
import { audit } from '../audit/audit.service';
import { isSurplus } from './intent-payments';

/**
 * Un cobro pagado dos veces y se devuelve el pago del que colgaba el adelanto: si los otros siguen cubriendo el cobro,
 * el adelanto y su precio pasan a uno de ellos. Se llama ANTES de revertir (lee lo que el pago tenía) y devuelve lo
 * que hay que hacer DESPUÉS, antes de repartir. Con la cuenta bloqueada.
 */
export async function carryAdvances(
  tx: TenantTransaction, organizationId: string, paymentId: string,
): Promise<() => Promise<void>> {
  const nothing = async () => {};
  const payment = await tx.payment.findFirstOrThrow({ where: { organizationId, id: paymentId }, select: { intentId: true } });
  const { intentId } = payment;
  if (!intentId) return nothing;
  const live = (await listAdvances(tx, organizationId, { paymentId })).filter((a) => a.status !== 'RELEASED');
  if (live.length === 0) return nothing;
  const ids = live.map((a) => a.id);
  const advances = await tx.paymentAdvance.findMany({
    where: { organizationId, id: { in: ids } },
    orderBy: [{ year: 'asc' }, { month: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
  });
  const frozen = (await tx.chargeAdjustment.groupBy({
    by: ['advanceId', 'chargeId'], where: { organizationId, advanceId: { in: ids } }, _sum: { amountCents: true },
  })).filter((f) => (f._sum.amountCents ?? 0n) > 0n);

  return async () => {
    const intent = await tx.paymentIntent.findFirstOrThrow({ where: { organizationId, id: intentId }, select: { amountCents: true } });
    const payments = await tx.payment.findMany({
      where: { organizationId, intentId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, amountCents: true, reversal: { select: { paymentId: true } } },
    });
    const refunded = await refundedByPayment(tx, organizationId, payments.map((p) => p.id));
    if (!isSurplus(intent.amountCents, payments, paymentId, refunded)) return;

    for (const advance of advances) {
      const others = payments.filter((p) => !p.reversal);
      const held = await heldByPayment(tx, organizationId, others.map((p) => p.id));
      const heir = others.find((p) => p.amountCents - (held.get(p.id) ?? 0n) >= advance.amountCents);
      if (!heir) continue;
      // Si esa plata ya había pagado otra cosa, el adelanto tiene prioridad: aquello vuelve a deberse.
      const { _sum } = await tx.paymentAllocation.aggregate({ where: { organizationId, paymentId: heir.id }, _sum: { amountCents: true } });
      const free = heir.amountCents - (held.get(heir.id) ?? 0n) - (_sum.amountCents ?? 0n);
      await unapply(tx, organizationId, heir.id, advance.amountCents - free);
      const { accountId, year, month, personId, disciplineId, amountCents, freezePrice, quotedAt, quotedDueDate } = advance;
      const created = await tx.paymentAdvance.create({
        data: {
          organizationId, accountId, paymentId: heir.id, year, month, personId, disciplineId, amountCents, freezePrice,
          quotedAt, quotedDueDate,
        },
      });
      const bonus = frozen.find((f) => f.advanceId === advance.id);
      if (bonus) await applyPriceFreeze(tx, organizationId, [{ chargeId: bonus.chargeId, advanceId: created.id, cents: bonus._sum.amountCents! }], null);
      await audit(tx, organizationId, {
        userId: null, entity: 'payment', entityId: heir.id, action: 'inherit-advance',
        after: { fromPaymentId: paymentId, advanceId: created.id, amountCents },
      });
    }
  };
}
