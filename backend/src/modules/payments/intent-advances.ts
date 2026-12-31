import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { type AdvanceSlot, listAdvances, planIntentAdvances, slotKey } from '../finance/advances';
import { advanceOptions, attachAdvances } from '../finance/advances.service';
import { freezeRuleAt, getCollectionRules } from '../finance/collection-rules.service';
import { emittedAt } from '../finance/emission-marks';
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
    const current = await tx.charge.findMany({
      where: { organizationId, accountId: intent.accountId },
      select: { id: true, createdAt: true, billingPeriod: { select: { id: true, issuedAt: true } } },
    });
    const issuedAt = await emittedAt(tx, organizationId, current.flatMap((c) => c.billingPeriod?.id ?? []));
    const since = new Set(current.filter((c) => issuedAt(c) > approvedAt!).map((c) => c.id));
    debtCents = charges.reduce((acc, c) => (since.has(c.id) ? acc : acc + c.outstandingCents), 0n);
  }
  const owed = new Set(
    charges
      .filter((c) => c.type === 'FEE' && c.period && c.outstandingCents > 0n)
      .map((c) => slotKey({ ...c.period!, personId: c.personId, disciplineId: c.disciplineId }))
      .filter((key) => !late.has(key)),
  );
  const { reserve, shortCents } = planIntentAdvances(quoted, taken, owed, amountCents, debtCents);
  // Sin fecha de aprobación no se sabe si pagó antes de una suba: no se congela y, si hay una en juego, se revisa.
  const rise = approvedAt || refunded ? 0n : await riseAtStake(tx, organizationId, intent.accountId, quoted, taken, charges);
  const review = rise > 0n ? { reason: 'PRICE_UNCONFIRMED', excessCents: rise }
    // La plata ya entró: se toma, y alguien mira por qué no alcanzó para lo que se quiso adelantar.
    : shortCents > 0n ? { reason: 'ADVANCE_SHORT', excessCents: shortCents } : null;
  if (review) await tx.paymentReview.create({ data: { organizationId, paymentId, ...review } });
  const quotes = reserve.map((a) => ({ ...a, personName: null, disciplineName: null }));
  // Cada cuota reservada quedó cubierta entera y conserva su precio, aunque las demás no hayan alcanzado.
  await attachAdvances(tx, organizationId, intent.accountId, paymentId, quotes, {
    quotedAt: intent.createdAt, paidAt: approvedAt, freeze: !refunded && approvedAt !== null,
  });
  if (late.size === 0) return;
  // La emisión ya pasó: la bonificación que habría puesto se agrega ahora, antes de aplicar el pago.
  const created = await tx.paymentAdvance.findMany({ where: { organizationId, paymentId } });
  await applyPriceFreeze(tx, organizationId, created.flatMap((advance) => {
    const found = late.get(slotKey(advance));
    return found && found.cents > 0n ? [{ chargeId: found.chargeId, advanceId: advance.id, cents: found.cents }] : [];
  }), null);
}

/** Cuánto más que lo cotizado salen hoy las cuotas elegidas, con el congelado encendido. */
async function riseAtStake(
  tx: TenantTransaction,
  organizationId: string,
  accountId: string,
  quoted: readonly (AdvanceSlot & { amountCents: bigint })[],
  taken: ReadonlySet<string>,
  charges: Awaited<ReturnType<typeof getAccountStatement>>['charges'],
): Promise<bigint> {
  if (!(await getCollectionRules(tx, organizationId)).freezeAdvancePrice) return 0n;
  const today = new Map((await advanceOptions(tx, organizationId, accountId)).options.map((o) => [slotKey(o), o.amountCents]));
  for (const c of charges) {
    if (c.type === 'FEE' && c.period && c.outstandingCents > 0n) {
      today.set(slotKey({ ...c.period, personId: c.personId, disciplineId: c.disciplineId }), c.outstandingCents);
    }
  }
  return quoted.reduce((acc, q) => {
    const now = taken.has(slotKey(q)) ? undefined : today.get(slotKey(q));
    return now !== undefined && now > q.amountCents ? acc + now - q.amountCents : acc;
  }, 0n);
}
