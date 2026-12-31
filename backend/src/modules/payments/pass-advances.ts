import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { audit } from '../audit/audit.service';
import { heldByPayment, refundedByPayment } from '../finance/advances';
import { slotKey } from '../finance/advance-slot';
import { emittedAt } from '../finance/emission-marks';
import { lateCharges } from '../finance/late-freeze';
import { applyPriceFreeze } from '../finance/price-freeze';
import { unapply } from '../finance/unapply';
import { isSurplus } from './intent-payments';

/** Con este motivo libera una devolución parcial. La política de desaplicación de la base lo reconoce. */
export const PARTIAL_REFUND_RELEASE = 'Devolución parcial del medio de cobro';

/**
 * Un cobro pagado dos veces y el pago del que colgaba el adelanto termina devuelto entero: si los otros siguen cubriendo
 * el cobro, el adelanto y su precio pasan a uno de ellos, aunque antes se hubiera devuelto una parte. Se llama después
 * de revertir (o de anotar la devolución) y antes de repartir, con la cuenta bloqueada. Repetirlo no hace nada.
 */
export async function passAdvances(tx: TenantTransaction, organizationId: string, paymentId: string): Promise<void> {
  const source = await tx.payment.findFirstOrThrow({
    where: { organizationId, id: paymentId }, select: { intentId: true, accountId: true, paidAt: true },
  });
  const { intentId, accountId } = source;
  if (!intentId) return;
  // Los que seguían suyos y los que liberó una devolución parcial; los que liberó una persona no vuelven.
  const advances = await tx.paymentAdvance.findMany({
    where: { organizationId, paymentId, OR: [{ release: { is: null } }, { release: { is: { reason: PARTIAL_REFUND_RELEASE } } }] },
    orderBy: [{ year: 'asc' }, { month: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
  });
  if (advances.length === 0) return;
  const intent = await tx.paymentIntent.findFirstOrThrow({ where: { organizationId, id: intentId }, select: { amountCents: true } });
  const payments = await tx.payment.findMany({
    where: { organizationId, intentId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, amountCents: true, reversal: { select: { paymentId: true } } },
  });
  const refunded = await refundedByPayment(tx, organizationId, payments.map((p) => p.id));
  if (!isSurplus(intent.amountCents, payments, paymentId, refunded)) return;
  const others = payments.filter((p) => !p.reversal && p.id !== paymentId);

  for (const advance of advances) {
    const { year, month, personId, disciplineId, amountCents, freezePrice, quotedAt, quotedDueDate } = advance;
    const taken = await tx.paymentAdvance.count({
      where: { organizationId, paymentId: { in: others.map((p) => p.id) }, year, month, personId, disciplineId, release: { is: null } },
    });
    if (taken > 0) continue;
    const held = await heldByPayment(tx, organizationId, others.map((p) => p.id));
    const heir = others.find((p) => p.amountCents - (held.get(p.id) ?? 0n) >= amountCents);
    if (!heir) continue;

    const charge = await tx.charge.findFirst({
      where: { organizationId, accountId, type: 'FEE', personId, disciplineId, billingPeriod: { is: { year, month } } },
      select: { id: true, createdAt: true, billingPeriod: { select: { id: true, issuedAt: true } } },
    });
    // Lo que el heredero le había pagado a esa cuota se rehace con el adelanto.
    if (charge) {
      const { _sum } = await tx.paymentAllocation.aggregate({
        where: { organizationId, paymentId: heir.id, chargeId: charge.id }, _sum: { amountCents: true },
      });
      if (_sum.amountCents! > 0n) {
        await tx.paymentAllocation.create({
          data: { organizationId, paymentId: heir.id, chargeId: charge.id, amountCents: -_sum.amountCents! },
        });
      }
    }
    // Si su plata ya había pagado otra cosa, el adelanto tiene prioridad: aquello vuelve a deberse.
    const { _sum } = await tx.paymentAllocation.aggregate({ where: { organizationId, paymentId: heir.id }, _sum: { amountCents: true } });
    const free = heir.amountCents - (held.get(heir.id) ?? 0n) - (_sum.amountCents ?? 0n);
    await unapply(tx, organizationId, heir.id, amountCents - free);

    const created = await tx.paymentAdvance.create({
      data: {
        organizationId, accountId, paymentId: heir.id, year, month, personId, disciplineId, amountCents, freezePrice,
        quotedAt, quotedDueDate,
      },
    });
    await audit(tx, organizationId, {
      userId: null, entity: 'payment', entityId: heir.id, action: 'inherit-advance',
      after: { fromPaymentId: paymentId, advanceId: created.id, amountCents },
    });
    if (!charge || !freezePrice) continue;

    // La cuota ya salió: la bonificación que tuvo, o la que le habría tocado si no llegó a tenerla.
    const [row] = await tx.$queryRaw<{ outstanding: bigint }[]>`
      SELECT app_charge_outstanding(${organizationId}::uuid, ${charge.id}::uuid) AS outstanding`;
    const outstanding = row?.outstanding ?? 0n;
    const { _sum: had } = await tx.chargeAdjustment.aggregate({
      where: { organizationId, chargeId: charge.id, advanceId: advance.id, amountCents: { gt: 0n } }, _sum: { amountCents: true },
    });
    let cents = had.amountCents ?? 0n;
    if (cents === 0n && charge.billingPeriod) {
      const issuedAt = (await emittedAt(tx, organizationId, [charge.billingPeriod.id]))(charge);
      // Solo si se pagó antes de que la cuota saliera.
      if (issuedAt >= source.paidAt) {
        const late = await lateCharges(
          tx, organizationId, accountId,
          [{ year, month, personId, disciplineId, amountCents, quotedDueDate: quotedDueDate?.toISOString().slice(0, 10) }],
          { approvedAt: source.paidAt, quotedAt }, new Map([[charge.id, outstanding]]),
        );
        cents = late.get(slotKey({ year, month, personId, disciplineId }))?.cents ?? 0n;
      }
    }
    if (cents > outstanding) cents = outstanding;
    if (cents > 0n) await applyPriceFreeze(tx, organizationId, [{ chargeId: charge.id, advanceId: created.id, cents }], null);
  }
}
