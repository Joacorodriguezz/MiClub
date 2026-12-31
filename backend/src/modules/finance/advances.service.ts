import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { badRequest, conflict, notFound, HttpError } from '../../shared/errors/http-error';
import { formatDateOnly, parseDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { audit } from '../audit/audit.service';
import { type AdvanceSlot, type AdvanceView, listAdvances, slotKey, heldByPayment, refundedByPayment } from './advances';
import { freezeRuleAt, getCollectionRules } from './collection-rules.service';
import { planDisciplineFees, usesDisciplines } from './discipline-billing.service';
import { formatPesos } from './discounts';
import { previewFees } from './fees.service';
import { allocateOpenBalance, getAccountStatement, lockAccount } from './ledger.service';

/**
 * Adelanto de cuotas: la única regla de negocio, la misma para el pago online y para el que carga el
 * club. El precio lo calcula siempre el servidor, con las mismas funciones que la emisión (incluidos
 * descuentos y becas), y la temporada llega hasta diciembre del año en curso.
 */

export interface AdvanceQuote extends AdvanceSlot {
  personName: string | null;
  disciplineName: string | null;
  amountCents: bigint;
  /** Vencimiento con el que se cotizó (`YYYY-MM-DD`): con él se sabe qué precio de lista regía. */
  quotedDueDate?: string;
}

export interface AdvanceOption extends AdvanceQuote {
  status: 'AVAILABLE' | 'ADVANCED';
}

/**
 * Las cuotas que la cuenta puede adelantar: desde el mes en curso hasta diciembre, solo meses que
 * todavía no se emitieron y en los que el concepto se cobra.
 */
export async function advanceOptions(
  tx: TenantTransaction,
  organizationId: string,
  accountId: string,
  today: string = todayInArgentina(),
): Promise<{ year: number; priceFrozen: boolean; options: AdvanceOption[] }> {
  const [year, currentMonth] = today.split('-').map(Number) as [number, number];
  const [periods, organization, byDiscipline, advances] = await Promise.all([
    tx.billingPeriod.findMany({ where: { organizationId, year }, select: { id: true, month: true, status: true, dueDate: true } }),
    tx.organization.findFirstOrThrow({ where: { id: organizationId }, select: { dueDay: true } }),
    usesDisciplines(tx, organizationId),
    listAdvances(tx, organizationId, { accountId, year }),
  ]);
  const advanced = new Set(advances.filter((a) => a.status !== 'RELEASED').map(slotKey));

  const options: AdvanceOption[] = [];
  for (let month = currentMonth; month <= 12; month += 1) {
    const period = periods.find((p) => p.month === month);
    if (period && period.status !== 'OPEN') continue;
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const target = {
      id: period?.id ?? null, year, month, accountId,
      dueDate: period?.dueDate ?? new Date(Date.UTC(year, month - 1, Math.min(organization.dueDay, lastDay))),
    };
    const quotes: AdvanceQuote[] = [];
    if (byDiscipline) {
      const plan = await planDisciplineFees(tx, organizationId, target);
      quotes.push(...plan.items.filter((i) => i.netCents > 0n).map((i) => ({
        year, month, personId: i.personId, disciplineId: i.disciplineId,
        personName: i.personName, disciplineName: i.disciplineName, amountCents: i.netCents,
      })));
    } else {
      const preview = await previewFees(tx, organizationId, target);
      // Con un precio sin cargar no se puede saber cuánto es: no se ofrece.
      if (preview.categoriesWithoutPrice.length === 0) {
        quotes.push(...preview.items.map((i) => ({
          year, month, personId: null, disciplineId: null, personName: null, disciplineName: null, amountCents: i.amountCents,
        })));
      }
    }
    const quotedDueDate = formatDateOnly(target.dueDate);
    options.push(...quotes.map((q) => ({ ...q, quotedDueDate, status: advanced.has(slotKey(q)) ? 'ADVANCED' as const : 'AVAILABLE' as const })));
  }
  return { year, priceFrozen: (await getCollectionRules(tx, organizationId)).freezeAdvancePrice, options };
}

const monthLabel = (s: AdvanceSlot) => `${String(s.month).padStart(2, '0')}/${s.year}`;

/** Convierte lo que eligió la persona en cuotas con el precio del servidor, o explica por qué no se puede. */
export async function resolveAdvances(
  tx: TenantTransaction,
  organizationId: string,
  accountId: string,
  slots: AdvanceSlot[],
): Promise<AdvanceQuote[]> {
  if (slots.length === 0) return [];
  if (new Set(slots.map(slotKey)).size !== slots.length) throw badRequest('advance: hay una cuota repetida');
  const { options } = await advanceOptions(tx, organizationId, accountId);
  const byKey = new Map(options.map((o) => [slotKey(o), o]));
  return slots.map((slot) => {
    const option = byKey.get(slotKey(slot));
    if (!option) {
      throw conflict(`No se puede adelantar ${monthLabel(slot)}: ya se emitió, está fuera de la temporada o esa cuota no se cobra ese mes`);
    }
    if (option.status === 'ADVANCED') throw conflict(`La cuota de ${monthLabel(slot)} ya está adelantada`);
    return {
      ...slot, personName: option.personName, disciplineName: option.disciplineName, amountCents: option.amountCents,
      quotedDueDate: option.quotedDueDate!,
    };
  });
}

export const totalOf = (quotes: readonly { amountCents: bigint }[]) => quotes.reduce((acc, q) => acc + q.amountCents, 0n);

/**
 * La regla de lo que carga el club: no se paga de más. Sin adelantos, hasta lo que se debe; con
 * adelantos, exactamente lo que se debe más las cuotas elegidas (primero se cancela la deuda).
 */
export async function checkAmountCovers(
  tx: TenantTransaction,
  organizationId: string,
  accountId: string,
  amountCents: bigint,
  quotes: readonly AdvanceQuote[],
  method: string,
  /** El dinero ya entró (transferencia): puede sobrar, pero tiene que alcanzar para lo que se adelanta. */
  acceptExcess = false,
): Promise<void> {
  const { debtCents } = (await getAccountStatement(tx, organizationId, accountId)).totals;
  // Una transferencia ya entró: la respuesta dice cuánto sobra y qué se puede hacer con eso.
  const over = (excess: bigint, options: string[]) =>
    method === 'TRANSFER' && excess > 0n ? { excessCents: Number(excess), options } : undefined;
  if (quotes.length === 0) {
    if (amountCents > debtCents) {
      throw new HttpError(
        409,
        `El pago (${formatPesos(amountCents)}) supera lo que se debe (${formatPesos(debtCents)}). Para cobrar de más indicá qué cuotas se adelantan`
          + (method === 'TRANSFER' ? ' o dejá el resto para revisar' : ''),
        over(amountCents - debtCents, ['advance', 'reviewExcess']),
      );
    }
    return;
  }
  const expected = debtCents + totalOf(quotes);
  if (acceptExcess ? amountCents < expected : amountCents !== expected) {
    throw new HttpError(
      409,
      `El pago tiene que ser de ${formatPesos(expected)}: ${formatPesos(debtCents)} de deuda y ${formatPesos(totalOf(quotes))} de cuotas adelantadas`,
      over(amountCents - expected, ['reviewExcess']),
    );
  }
}

export async function attachAdvances(
  tx: TenantTransaction,
  organizationId: string,
  accountId: string,
  paymentId: string,
  quotes: readonly AdvanceQuote[],
  /**
   * `quotedAt`: cuándo se cotizó un cobro en línea. `paidAt`: cuándo lo aprobó el proveedor. `freeze: false`: entró
   * menos de lo cotizado.
   */
  quoted: { quotedAt?: Date; paidAt?: Date | null; freeze?: boolean } = {},
): Promise<void> {
  if (quotes.length === 0) return;
  // Vale la regla vigente al pagar: queda guardada en el adelanto.
  const freezePrice = quoted.freeze !== false && (await freezeRuleAt(tx, organizationId, quoted.paidAt ?? new Date()));
  // De a una: el trigger suma lo ya insertado.
  for (const { year, month, personId, disciplineId, amountCents, quotedDueDate } of quotes) {
    await tx.paymentAdvance.create({
      data: {
        organizationId, accountId, paymentId, year, month, personId, disciplineId, amountCents, freezePrice,
        ...(quoted.quotedAt ? { quotedAt: quoted.quotedAt } : {}),
        ...(quotedDueDate ? { quotedDueDate: parseDateOnly(quotedDueDate, 'quotedDueDate') } : {}),
      },
    });
  }
}

/** Alguien decide sobre un sobrante o un adelanto sin cuota: vuelve a ser saldo a favor común. */
export async function releaseAdvance(
  tx: TenantTransaction,
  organizationId: string,
  accountId: string,
  advanceId: string,
  userId: string,
  reason: string,
) {
  await lockAccount(tx, accountId);
  const advance = (await listAdvances(tx, organizationId, { accountId })).find((a) => a.id === advanceId);
  if (!advance) throw notFound('Adelanto inexistente');
  if (advance.status === 'RELEASED') return { id: advanceId, releasedCents: 0n };
  if (advance.status !== 'SURPLUS' && advance.status !== 'NO_CHARGE') {
    throw conflict('Solo se libera un sobrante o un adelanto cuya cuota no se cobró. Para deshacer el pago, revertilo');
  }
  await tx.paymentAdvanceRelease.create({ data: { organizationId, advanceId, userId, reason } });
  await audit(tx, organizationId, {
    userId, entity: 'payment', entityId: advance.paymentId, action: 'release-advance',
    after: { advanceId, heldCents: advance.heldCents, reason },
  });
  await allocateOpenBalance(tx, organizationId, accountId);
  return { id: advanceId, releasedCents: advance.heldCents };
}

/**
 * Los adelantos que esperan una decisión (SURPLUS o NO_CHARGE). El filtro va en SQL: traer todos los del club para
 * mirar su estado pasaba el límite de parámetros de una consulta.
 */
async function pendingAdvances(tx: TenantTransaction, organizationId: string, today: string): Promise<AdvanceView[]> {
  const month = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7));
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT v.id FROM payment_advances v
    LEFT JOIN payment_advance_settlements s ON s.advance_id = v.id
    LEFT JOIN people p ON p.organization_id = v.organization_id AND p.id = v.person_id
    WHERE v.organization_id = ${organizationId}::uuid
      AND NOT EXISTS (SELECT 1 FROM payment_advance_releases x WHERE x.advance_id = v.id)
      AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.payment_id = v.payment_id)
      AND CASE WHEN s.advance_id IS NOT NULL THEN s.applied_cents < v.amount_cents
          ELSE v.year * 12 + v.month < ${month}
            OR p.status = 'INACTIVE'
            OR (v.person_id IS NULL AND NOT EXISTS (SELECT 1 FROM people q WHERE q.organization_id = v.organization_id
                  AND q.account_id = v.account_id AND q.status <> 'INACTIVE'))
            OR EXISTS (SELECT 1 FROM billing_periods bp WHERE bp.organization_id = v.organization_id
                  AND bp.year = v.year AND bp.month = v.month AND bp.status <> 'OPEN')
          END
    ORDER BY v.year, v.month, v.created_at, v.id`;
  const found: AdvanceView[] = [];
  for (let start = 0; start < rows.length; start += 5_000) {
    const ids = rows.slice(start, start + 5_000).map((r) => r.id);
    found.push(...await listAdvances(tx, organizationId, { id: { in: ids } }));
  }
  return found.filter((a) => a.status === 'SURPLUS' || a.status === 'NO_CHARGE');
}

/** Todo lo que espera una decisión: dinero de más y adelantos con sobrante o sin cuota. */
export async function listPaymentReviews(tx: TenantTransaction, organizationId: string, today: string = todayInArgentina()) {
  const [reviews, advances] = await Promise.all([
    tx.paymentReview.findMany({
      where: { organizationId, resolvedAt: null, payment: { reversal: null } },
      orderBy: { createdAt: 'asc' },
      include: {
        payment: {
          select: {
            accountId: true, method: true, amountCents: true, paidAt: true, account: { select: { name: true } },
            allocations: { select: { amountCents: true } },
          },
        },
      },
    }),
    pendingAdvances(tx, organizationId, today),
  ]);
  const pending: AdvanceView[] = advances;
  const names = new Map(
    (await tx.account.findMany({
      where: { organizationId, id: { in: [...new Set(pending.map((a) => a.accountId))] } }, select: { id: true, name: true },
    })).map((a) => [a.id, a.name]),
  );
  // Lo libre se mira hoy: una emisión posterior pudo haberlo consumido. El faltante de un adelanto no cambia.
  const ids = reviews.map((r) => r.paymentId);
  const [held, refunded] = [await heldByPayment(tx, organizationId, ids), await refundedByPayment(tx, organizationId, ids)];
  const excess = reviews.map((r) => {
    const free = r.payment.amountCents - r.payment.allocations.reduce((acc, a) => acc + a.amountCents, 0n)
      - (held.get(r.paymentId) ?? 0n);
    return {
      paymentId: r.paymentId, accountId: r.payment.accountId, accountName: r.payment.account.name, reason: r.reason,
      /** Plata del pago libre hoy. */
      excessCents: free > 0n ? free : 0n,
      /** Cotizado en el cobro en línea que no alcanzó a reservarse. */
      shortCents: (r.reason === 'ADVANCE_SHORT' ? r.excessCents : 0n) + r.lostCents,
      /** Suba que no se congeló porque el cobro llegó sin fecha de aprobación. */
      riseCents: r.reason === 'PRICE_UNCONFIRMED' ? r.excessCents : 0n,
      refundedCents: refunded.get(r.paymentId) ?? 0n,
      amountCents: r.payment.amountCents, method: r.payment.method, paidAt: r.payment.paidAt,
    };
  });
  return {
    excess: excess.filter((r) => r.excessCents > 0n || r.shortCents > 0n || r.refundedCents > 0n || r.riseCents > 0n),
    advances: pending.map((a) => ({ ...a, accountName: names.get(a.accountId) ?? '' })),
  };
}

/** Deja asentado que alguien miró el dinero de más. No mueve plata: para devolverla se revierte el pago. */
export async function resolvePaymentReview(
  tx: TenantTransaction,
  organizationId: string,
  paymentId: string,
  userId: string,
  resolution: string,
) {
  const { count } = await tx.paymentReview.updateMany({
    where: { organizationId, paymentId, resolvedAt: null },
    data: { resolvedAt: new Date(), resolvedByUserId: userId, resolution },
  });
  if (count === 0) throw notFound('No hay una revisión pendiente para ese pago');
  await audit(tx, organizationId, { userId, entity: 'payment', entityId: paymentId, action: 'resolve-review', after: { resolution } });
}
