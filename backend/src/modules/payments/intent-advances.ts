import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { type AdvanceSlot, listAdvances, planIntentAdvances, slotKey } from '../finance/advances';
import { attachAdvances } from '../finance/advances.service';
import { freezeRuleAt } from '../finance/collection-rules.service';
import { type LateCharge, lateCharges } from '../finance/late-freeze';
import { applyPriceFreeze } from '../finance/price-freeze';
import { getAccountStatement } from '../finance/ledger.service';

// Lo que un cobro en línea adelanta: queda congelado en la intención y se reserva cuando entra la plata.

export type StoredAdvance = AdvanceSlot & { amountCents: string; quotedDueDate?: string };
export const storedAdvances = (value: unknown) => (value ?? []) as StoredAdvance[];

/** Para reutilizar un checkout: mismas cuotas adelantadas y mismos precios. */
export const advancesSignature = (list: readonly StoredAdvance[]) =>
  list.map((a) => `${slotKey(a)}:${a.amountCents}`).sort().join();

/**
 * Reserva lo que la intención adelantaba. No adelanta dos veces una cuota (si mientras tanto el club
 * cargó el mismo adelanto, o el mismo link se pagó antes) ni más de lo que entró: lo que quede afuera se
 * marca para revisar.
 */
export async function attachIntentAdvances(
  tx: TenantTransaction,
  organizationId: string,
  intent: { accountId: string; advances: unknown; createdAt: Date },
  paymentId: string,
  amountCents: bigint,
  /** `approvedAt`: fecha de aprobación del proveedor. `refunded`: ya devolvió algo, no conserva el precio. */
  provider: { approvedAt: Date | null; refunded: boolean },
) {
  const stored = storedAdvances(intent.advances);
  if (stored.length === 0) return;
  const taken = new Set(
    (await listAdvances(tx, organizationId, { accountId: intent.accountId }))
      .filter((a) => a.status !== 'RELEASED').map(slotKey),
  );
  // La deuda de hoy: este pago todavía no se aplicó.
  const { charges, totals } = await getAccountStatement(tx, organizationId, intent.accountId);
  const quoted = stored.map((a) => ({ ...a, amountCents: BigInt(a.amountCents) }));
  const { approvedAt, refunded } = provider;
  // Cuotas emitidas entre el pago y este aviso: al pagar no se debían.
  const late = approvedAt && !refunded && (await freezeRuleAt(tx, organizationId, approvedAt))
    ? await lateCharges(
      tx, organizationId, intent.accountId, quoted.filter((q) => !taken.has(slotKey(q))),
      { approvedAt, quotedAt: intent.createdAt }, new Map(charges.map((c) => [c.id, c.outstandingCents])),
    )
    : new Map<string, LateCharge>();
  let debtCents = totals.debtCents;
  if (late.size > 0) {
    const since = new Set((await tx.charge.findMany({
      where: { organizationId, accountId: intent.accountId, createdAt: { gt: approvedAt! } }, select: { id: true },
    })).map((c) => c.id));
    debtCents = charges.reduce((acc, c) => (since.has(c.id) ? acc : acc + c.outstandingCents), 0n);
  }
  const owed = new Set(
    charges
      .filter((c) => c.type === 'FEE' && c.period && c.outstandingCents > 0n)
      .map((c) => slotKey({ ...c.period!, personId: c.personId, disciplineId: c.disciplineId }))
      .filter((key) => !late.has(key)),
  );
  const { reserve, shortCents } = planIntentAdvances(quoted, taken, owed, amountCents, debtCents);
  if (shortCents > 0n) {
    // La plata ya entró: se toma, y alguien mira por qué no alcanzó para lo que se quiso adelantar.
    await tx.paymentReview.create({
      data: { organizationId, paymentId, reason: 'ADVANCE_SHORT', excessCents: shortCents },
    });
  }
  const quotes = reserve.map((a) => ({ ...a, personName: null, disciplineName: null }));
  // Con menos plata que la cotizada no se congela el precio.
  await attachAdvances(tx, organizationId, intent.accountId, paymentId, quotes, {
    quotedAt: intent.createdAt, paidAt: approvedAt, freeze: shortCents === 0n,
  });
  if (shortCents > 0n || late.size === 0) return;
  // La emisión ya pasó: la bonificación que habría puesto se agrega ahora, antes de aplicar el pago.
  const created = await tx.paymentAdvance.findMany({ where: { organizationId, paymentId } });
  await applyPriceFreeze(tx, organizationId, created.flatMap((advance) => {
    const found = late.get(slotKey(advance));
    return found && found.cents > 0n ? [{ chargeId: found.chargeId, advanceId: advance.id, cents: found.cents }] : [];
  }), null);
}
