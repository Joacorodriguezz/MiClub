import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { todayInArgentina } from '../../shared/utils/dates';

/**
 * Lectura de los adelantos de cuotas. El estado se deriva (regla 5): no se guarda. Los de un pago
 * revertido no existen. No importa el ledger, así el ledger puede usarlo.
 */

export interface AdvanceSlot {
  year: number;
  month: number;
  /** Null en la cuota por cuenta (club sin disciplinas). */
  personId: string | null;
  /** Null en la cuota social y en la cuota por cuenta. */
  disciplineId: string | null;
}

export const slotKey = (s: AdvanceSlot) => `${s.year}-${s.month}|${s.personId ?? ''}|${s.disciplineId ?? ''}`;

/**
 * - PENDING: la cuota de ese mes todavía no se emitió.
 * - APPLIED: se aplicó entero a la cuota.
 * - SURPLUS: la cuota costó menos; sobra `heldCents` y alguien tiene que decidir.
 * - NO_CHARGE: ese mes ya se emitió sin esa cuota, terminó sin emitirse, o la persona se dio de baja; alguien tiene
 *   que decidir.
 * - RELEASED: se liberó; el dinero volvió a ser saldo a favor común.
 */
export type AdvanceStatus = 'PENDING' | 'APPLIED' | 'SURPLUS' | 'NO_CHARGE' | 'RELEASED';

export interface AdvanceView extends AdvanceSlot {
  id: string;
  paymentId: string;
  accountId: string;
  personName: string | null;
  disciplineName: string | null;
  amountCents: bigint;
  appliedCents: bigint;
  /** Lo reservado que no se consume en otra deuda. */
  heldCents: bigint;
  status: AdvanceStatus;
  /** Si la cuota sube, no se paga la diferencia. */
  priceFrozen: boolean;
}

export async function listAdvances(
  tx: TenantTransaction,
  organizationId: string,
  where: { accountId?: string; year?: number; paymentId?: string; id?: { in: string[] } } = {},
): Promise<AdvanceView[]> {
  const rows = await tx.paymentAdvance.findMany({
    where: { organizationId, ...where, payment: { reversal: null } },
    orderBy: [{ year: 'asc' }, { month: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true, paymentId: true, accountId: true, year: true, month: true, personId: true, disciplineId: true, amountCents: true,
      freezePrice: true, payment: { select: { refunds: { select: { id: true }, take: 1 } } },
      person: { select: { firstName: true, lastName: true, status: true } },
      account: { select: { people: { where: { status: { not: 'INACTIVE' } }, select: { id: true }, take: 1 } } },
      discipline: { select: { name: true } },
      settlement: { select: { appliedCents: true } },
      release: { select: { createdAt: true } },
    },
  });
  if (rows.length === 0) return [];
  const issued = new Set(
    (await tx.billingPeriod.findMany({
      where: { organizationId, status: { not: 'OPEN' }, year: { in: [...new Set(rows.map((r) => r.year))] } },
      select: { year: true, month: true },
    })).map((p) => `${p.year}-${p.month}`),
  );
  const thisMonth = todayInArgentina().slice(0, 7);
  return rows.map(({ person, account, discipline, settlement, release, freezePrice, payment, ...r }) => {
    const over = `${r.year}-${String(r.month).padStart(2, '0')}` < thisMonth;
    const appliedCents = settlement?.appliedCents ?? 0n;
    const status: AdvanceStatus = release
      ? 'RELEASED'
      : settlement
        ? (appliedCents >= r.amountCents ? 'APPLIED' : 'SURPLUS')
        // La cuota por cuenta no tiene persona: si ya no queda nadie en la cuenta, no se va a cobrar.
        : (person ? person.status === 'INACTIVE' : account.people.length === 0) || over || issued.has(`${r.year}-${r.month}`) ? 'NO_CHARGE' : 'PENDING';
    return {
      ...r,
      personName: person ? `${person.lastName}, ${person.firstName}` : null,
      disciplineName: discipline?.name ?? null,
      appliedCents,
      heldCents: status === 'RELEASED' || status === 'APPLIED' ? 0n : r.amountCents - appliedCents,
      status,
      priceFrozen: freezePrice && payment.refunds.length === 0,
    };
  });
}

/**
 * Qué cuotas cotizadas se reservan con lo que de verdad entró. Primero se cubre la deuda; lo que no alcance para una
 * cuota no se reserva y se informa como faltante. Una cuota ya emitida e impaga es parte de esa deuda.
 */
export function planIntentAdvances<T extends AdvanceSlot & { amountCents: bigint }>(
  quoted: readonly T[],
  taken: ReadonlySet<string>,
  owedSlots: ReadonlySet<string>,
  amountCents: bigint,
  debtCents: bigint,
): { reserve: T[]; shortCents: bigint } {
  let left = amountCents > debtCents ? amountCents - debtCents : 0n;
  let shortCents = 0n;
  const reserve: T[] = [];
  for (const quote of quoted) {
    const key = slotKey(quote);
    if (taken.has(key)) continue;
    if (owedSlots.has(key)) {
      if (amountCents < debtCents) shortCents += quote.amountCents;
    } else if (quote.amountCents > left) shortCents += quote.amountCents;
    else {
      left -= quote.amountCents;
      reserve.push(quote);
    }
  }
  return { reserve, shortCents };
}

/** Lo devuelto por el medio de cobro, por pago. */
export async function refundedByPayment(
  tx: TenantTransaction,
  organizationId: string,
  paymentIds: string[],
): Promise<Map<string, bigint>> {
  const rows = await tx.paymentRefund.groupBy({
    by: ['paymentId'], where: { organizationId, paymentId: { in: paymentIds } }, _sum: { amountCents: true },
  });
  return new Map(rows.map((r) => [r.paymentId, r._sum.amountCents ?? 0n]));
}

/** Lo que el reparto FIFO no puede usar de cada pago: lo reservado por adelantos vigentes y lo devuelto. */
export async function heldByPayment(
  tx: TenantTransaction,
  organizationId: string,
  paymentIds: string[],
): Promise<Map<string, bigint>> {
  const rows = await tx.paymentAdvance.findMany({
    where: { organizationId, paymentId: { in: paymentIds }, release: { is: null } },
    select: { paymentId: true, amountCents: true, settlement: { select: { appliedCents: true } } },
  });
  const held = await refundedByPayment(tx, organizationId, paymentIds);
  for (const r of rows) {
    held.set(r.paymentId, (held.get(r.paymentId) ?? 0n) + r.amountCents - (r.settlement?.appliedCents ?? 0n));
  }
  return held;
}

/** Marca para revisar el dinero de un pago que no cancela nada ni está adelantado. */
export async function flagExcess(
  tx: TenantTransaction,
  organizationId: string,
  paymentId: string,
  reason: 'ONLINE_EXCESS' | 'TRANSFER_EXCESS',
  /* 'ADVANCE_SHORT' lo escribe el pago en línea, antes de repartir. */
): Promise<bigint> {
  const payment = await tx.payment.findFirstOrThrow({
    where: { organizationId, id: paymentId },
    select: { amountCents: true, allocations: { select: { amountCents: true } } },
  });
  const held = (await heldByPayment(tx, organizationId, [paymentId])).get(paymentId) ?? 0n;
  const excess = payment.amountCents - held - payment.allocations.reduce((acc, a) => acc + a.amountCents, 0n);
  if (excess > 0n) {
    await tx.paymentReview.createMany({
      data: [{ organizationId, paymentId, reason, excessCents: excess }], skipDuplicates: true,
    });
  }
  return excess;
}
