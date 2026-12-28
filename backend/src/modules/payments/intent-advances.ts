import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { type AdvanceSlot, listAdvances, planIntentAdvances, slotKey } from '../finance/advances';
import { attachAdvances } from '../finance/advances.service';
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
) {
  const stored = storedAdvances(intent.advances);
  if (stored.length === 0) return;
  const taken = new Set(
    (await listAdvances(tx, organizationId, { accountId: intent.accountId }))
      .filter((a) => a.status !== 'RELEASED').map(slotKey),
  );
  // La deuda de hoy: este pago todavía no se aplicó.
  const { charges, totals } = await getAccountStatement(tx, organizationId, intent.accountId);
  const owed = new Set(
    charges
      .filter((c) => c.type === 'FEE' && c.period && c.outstandingCents > 0n)
      .map((c) => slotKey({ ...c.period!, personId: c.personId, disciplineId: c.disciplineId })),
  );
  const { reserve, shortCents } = planIntentAdvances(
    stored.map((a) => ({ ...a, amountCents: BigInt(a.amountCents) })), taken, owed, amountCents, totals.debtCents,
  );
  if (shortCents > 0n) {
    // La plata ya entró: se toma, y alguien mira por qué no alcanzó para lo que se quiso adelantar.
    await tx.paymentReview.create({
      data: { organizationId, paymentId, reason: 'ADVANCE_SHORT', excessCents: shortCents },
    });
  }
  const quotes = reserve.map((a) => ({ ...a, personName: null, disciplineName: null }));
  // Con menos plata que la cotizada no se congela el precio.
  await attachAdvances(tx, organizationId, intent.accountId, paymentId, quotes, { quotedAt: intent.createdAt, freeze: shortCents === 0n });
}
