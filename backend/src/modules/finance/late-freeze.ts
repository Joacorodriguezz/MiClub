import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { slotKey } from './advance-slot';
import { planDisciplineFees } from './discipline-billing.service';
import { emittedAt } from './emission-marks';
import { previewFees } from './fees.service';
import { freezeCents, type PriceCutoffs } from './price-freeze';

/**
 * El precio congelado cuando el aviso del cobro llega después de emitida la cuota: quien pagó antes de la emisión
 * conserva el precio. `approvedAt` es la fecha de aprobación que informa el proveedor, nunca una del cliente.
 */

export interface LateCharge {
  chargeId: string;
  /** Bonificación que le habría puesto la emisión. */
  cents: bigint;
}

/**
 * Las cuotas cotizadas que se emitieron después del pago y siguen sin pagar del todo, por `slotKey`. La suba de lista
 * se calcula como al emitir, comparando la lista de la cotización con la que regía al emitirse.
 */
export async function lateCharges(
  tx: TenantTransaction,
  organizationId: string,
  accountId: string,
  quotes: readonly { year: number; month: number; personId: string | null; disciplineId: string | null; amountCents: bigint; quotedDueDate?: string }[],
  { approvedAt, quotedAt }: { approvedAt: Date; quotedAt: Date },
  outstandingOf: ReadonlyMap<string, bigint>,
): Promise<Map<string, LateCharge>> {
  const found = await tx.charge.findMany({
    where: {
      organizationId, accountId, type: 'FEE',
      billingPeriod: { is: { OR: quotes.map(({ year, month }) => ({ year, month })) } },
    },
    select: {
      id: true, personId: true, disciplineId: true, amountCents: true, createdAt: true,
      adjustments: { select: { amountCents: true } },
      billingPeriod: { select: { id: true, year: true, month: true, dueDate: true, issuedAt: true } },
    },
  });
  // Aprobado hasta el final de la emisión cuenta como anterior: ante la duda, a favor de la familia.
  const issuedAt = await emittedAt(tx, organizationId, found.map((c) => c.billingPeriod!.id));
  const charges = found.filter((c) => issuedAt(c) >= approvedAt);
  const quoted = new Map(quotes.map((q) => [slotKey(q), q]));
  // Si otro pago (o saldo a favor) ya la cubrió, no hay bonificación: la plata queda para revisar.
  const open = charges.flatMap((c) => {
    const slot = slotKey({ year: c.billingPeriod!.year, month: c.billingPeriod!.month, personId: c.personId, disciplineId: c.disciplineId });
    const quote = quoted.get(slot);
    return quote && (outstandingOf.get(c.id) ?? 0n) > 0n ? [{ ...c, slot, quote }] : [];
  });
  const skip = open.map((c) => c.id);

  const late = new Map<string, LateCharge>();
  for (const c of open) {
    const period = c.billingPeriod!;
    const target = { id: period.id, year: period.year, month: period.month, dueDate: period.dueDate, accountId };
    const netWith = async (at: Date, dueDate: string | null) => {
      if (c.personId === null) {
        const cutoffs: PriceCutoffs = new Map([[accountId, { at, dueDate, newcomersAt: c.createdAt }]]);
        return (await previewFees(tx, organizationId, target, cutoffs, skip)).items.find((i) => !i.personId)?.amountCents;
      }
      const cutoffs: PriceCutoffs = new Map([[c.slot, { at, dueDate }]]);
      const plan = await planDisciplineFees(tx, organizationId, target, cutoffs, skip);
      return plan.items.find((i) => i.personId === c.personId && i.disciplineId === c.disciplineId)?.netCents;
    };
    const atIssue = await netWith(c.createdAt, null);
    const atPayment = await netWith(quotedAt, c.quote.quotedDueDate ?? null);
    // Si con el padrón de hoy esa cuota ya no sale, no se puede separar la suba: queda como deuda para revisar.
    if (atIssue === undefined || atPayment === undefined) continue;
    const net = c.amountCents - c.adjustments.reduce((acc, x) => acc + x.amountCents, 0n);
    const rise = freezeCents(atIssue, atPayment);
    const cap = [net, outstandingOf.get(c.id)!].reduce((min, v) => (v < min ? v : min));
    const cents = rise < cap ? rise : cap;
    late.set(c.slot, { chargeId: c.id, cents });
  }
  return late;
}
