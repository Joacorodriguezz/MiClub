import type { ChargeAdjustmentType } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { badRequest, conflict, notFound } from '../../shared/errors/http-error';
import { formatDateOnly } from '../../shared/utils/dates';
import { audit } from '../audit/audit.service';
import { requireAccount } from '../people/people.service';
import { monthBounds } from './billing-months';
import { type ChargeToIssue, defaultChargeConcept } from './billing-periods.service';
import { getJoinProration } from './collection-rules.service';
import { priceHistory } from './discipline-billing.service';
import { priceAsOf, type PriceCutoffs } from './price-freeze';
import type { QuoteTarget } from './discipline-billing.service';
import { feePeople, feePrices } from './fee-sources';
import { freshAccountFees, type PriceFor, type Unpriced } from './fresh-fees';
import { allocateOpenBalance, lockAccount } from './ledger.service';
import { prorationLabel } from './proration';

export interface FeePreview {
  /** Cuotas nuevas que generaría la emisión. */
  items: (ChargeToIssue & { accountName: string; personName?: string })[];
  totalCents: bigint;
  alreadyIssuedCount: number;
  /** Cuentas cuya cuota da 0 (categorías exentas). */
  exemptCount: number;
  /** Socios activos que ingresaron después de ese mes: no se les cobra. */
  joinedLaterCount: number;
  /** Socios cuya cuota empieza el mes siguiente al alta. */
  deferredCount: number;
  /** Categorías con socios activos y sin precio: bloquean la emisión. */
  categoriesWithoutPrice: string[];
  unpriced: Unpriced[];
}

/**
 * Calcula la cuota de cada cuenta desde el padrón: suma el precio de la categoría de
 * cada socio activo que ingresó hasta el fin del período. El precio es el vigente al
 * vencimiento; si la categoría todavía no tenía precio a esa fecha, el primero cargado.
 *
 * Quien se sumó a una cuenta que ya tenía la cuota del mes sale aparte, en un renglón con `personId`.
 *
 * El mes del alta de cada socio sigue la regla del club (`proration.ts`): completo, proporcional o desde el siguiente.
 */
export async function previewFees(
  tx: TenantTransaction,
  organizationId: string,
  target: string | QuoteTarget,
  /** Para estas cuentas se usa la lista de precios que regía entonces (precio congelado). */
  cutoffs: PriceCutoffs = new Map(),
  /** Cargos que se calculan como si no estuvieran emitidos. */
  skipCharges: string[] = [],
): Promise<FeePreview> {
  const period = typeof target === 'string'
    ? await tx.billingPeriod.findFirst({ where: { organizationId, id: target } })
    : target;
  if (!period) throw notFound('Período inexistente');
  const periodId = period.id ?? '00000000-0000-0000-0000-000000000000';
  const accountId = typeof target === 'string' ? undefined : target.accountId;
  const dueDate = formatDateOnly(period.dueDate);

  const [people, prices, issued, rule] = await Promise.all([
    feePeople(tx, organizationId, accountId),
    feePrices(tx, organizationId, dueDate),
    tx.charge.findMany({
      where: { organizationId, billingPeriodId: periodId, type: 'FEE', id: { notIn: skipCharges } },
      select: { accountId: true, personId: true, memberIds: true },
    }),
    getJoinProration(tx, organizationId),
  ]);
  const history = cutoffs.size === 0 ? [] : (await priceHistory(tx, organizationId)).filter((r) => r.discipline_id === null);
  /** Si esa cuenta adelantó el mes con precio congelado, la lista que regía entonces. */
  const priceFor: PriceFor = (person, _disciplineId, current) => {
    const cutoff = cutoffs.get(person.accountId);
    const rows = history.filter((r) => r.category_id === person.categoryId);
    const at = cutoff && (person.createdAt! > cutoff.at ? cutoff.newcomersAt : cutoff.at);
    const old = at && priceAsOf(rows, at, cutoff.dueDate ?? dueDate);
    return old ? { disciplineId: null, categoryId: person.categoryId, cents: old.amount_cents, months: old.billing_months } : current;
  };
  const { last } = monthBounds(period.year, period.month);
  // Para una sola cuenta se miran todas las cuotas del mes: alguien suyo puede haber salido en la de otra.
  const relevant = accountId
    ? issued.filter((c) => c.accountId === accountId || c.memberIds.some((id) => people.some((p) => p.id === id)))
    : issued;
  const { fees, ...counts } = freshAccountFees({ period, people, prices, issued: relevant, rule, priceFor });
  const label = defaultChargeConcept(period);
  const items = fees.map(({ members, cents, ...fee }) => {
    const names = members.map((m) => (m.proration ? `${m.firstName}: ${prorationLabel(m.proration)}` : m.firstName));
    /** Quien se sumó después: el renglón es suyo, no de la cuenta. */
    const joined = fee.personId === null ? undefined : people.find((p) => p.id === fee.personId);
    const detailed = fee.personId !== null || members.length > 1 || members.some((m) => m.proration);
    return {
      ...fee, ...(joined ? { personName: `${joined.lastName}, ${joined.firstName}` } : {}), amountCents: cents, concept: detailed ? `${label} (${names.join(', ')})` : label, memberIds: members.map((m) => m.id),
    };
  });
  items.sort((a, b) => a.accountName.localeCompare(b.accountName, 'es'));
  return {
    items,
    totalCents: items.reduce((acc, item) => acc + item.amountCents, 0n),
    ...counts,
    joinedLaterCount: people.filter((p) => p.joinedOn > last).length,
  };
}

/** Cargo suelto: matrícula o cuota extraordinaria. */
export async function createCharge(
  tx: TenantTransaction,
  organizationId: string,
  input: {
    accountId: string; type: 'REGISTRATION' | 'EXTRAORDINARY'; concept: string; amountCents: bigint; dueDate: Date;
  },
  userId: string,
) {
  await requireAccount(tx, organizationId, input.accountId);
  await lockAccount(tx, input.accountId);
  const charge = await tx.charge.create({ data: { organizationId, ...input, createdByUserId: userId } });
  await audit(tx, organizationId, { userId, entity: 'charge', entityId: charge.id, action: 'create', after: charge });
  await allocateOpenBalance(tx, organizationId, input.accountId);
  return { id: charge.id };
}

/**
 * Bonifica o anula lo que falta pagar de un cargo con un contraasiento. El cargo
 * original no cambia. Lo ya pagado de una cuota no se toca: para eso se revierte el pago.
 *
 * Un recargo por mora se puede anular aunque esté pago: lo aplicado se devuelve con una aplicación en negativo y
 * queda como saldo a favor para la próxima cuota.
 *
 * Lo mismo con una cuota que se pagó con un adelanto: la beca o la anulación posterior devuelve lo que aquel adelanto
 * aplicó de más.
 *
 * Anular (`VOID`) una cuota anula también su recargo por mora: sin cuota no hay mora.
 * Una bonificación no toca el recargo ya aplicado.
 */
export async function adjustCharge(
  tx: TenantTransaction,
  organizationId: string,
  chargeId: string,
  input: { type: ChargeAdjustmentType; amountCents?: bigint; reason: string },
  userId: string,
) {
  const charge = await tx.charge.findFirst({ where: { organizationId, id: chargeId } });
  if (!charge) throw notFound('Cargo inexistente');
  await lockAccount(tx, charge.accountId);
  const [row] = await tx.$queryRaw<{ outstanding: bigint }[]>`
    SELECT app_charge_outstanding(${organizationId}::uuid, ${chargeId}::uuid) AS outstanding`;
  let releasedCents = 0n;
  if (input.type === 'VOID' && charge.type === 'LATE_FEE') {
    releasedCents = await releaseAllocations(tx, organizationId, chargeId);
  } else if (charge.type === 'FEE') {
    // Anular libera todo lo que aplicó el adelanto; bonificar, solo lo que no entra en lo que falta.
    const wanted = input.type === 'VOID' ? null : (input.amountCents ?? 0n) - (row?.outstanding ?? 0n);
    releasedCents = await releaseAdvanced(tx, organizationId, chargeId, wanted);
  }
  const outstanding = (row?.outstanding ?? 0n) + releasedCents;
  if (outstanding <= 0n) throw conflict('El cargo ya no tiene saldo pendiente');
  const amountCents = input.type === 'VOID' ? outstanding : input.amountCents;
  if (!amountCents) throw badRequest('Importe: es obligatorio en una bonificación');
  if (amountCents > outstanding) throw badRequest('La bonificación supera lo que falta pagar del cargo');
  const adjustment = await tx.chargeAdjustment.create({
    data: { organizationId, chargeId, type: input.type, amountCents, reason: releaseReason(input.reason, releasedCents), userId },
  });
  await audit(tx, organizationId, {
    userId, entity: 'charge', entityId: chargeId, action: input.type === 'VOID' ? 'void' : 'discount', after: adjustment,
  });
  let released = releasedCents;
  if (input.type === 'VOID') released += await voidLateFee(tx, organizationId, chargeId, input.reason, userId);
  // Lo devuelto va a las cuotas que estén abiertas; si no hay, espera la próxima.
  if (released > 0n) await allocateOpenBalance(tx, organizationId, charge.accountId);
  return { id: adjustment.id, amountCents, releasedCents: released };
}

/** Contraasiento de lo que cada pago le había aplicado a un recargo. Devuelve cuánto quedó a favor. */
async function releaseAllocations(tx: TenantTransaction, organizationId: string, chargeId: string): Promise<bigint> {
  const applied = await tx.paymentAllocation.groupBy({
    by: ['paymentId'],
    where: { organizationId, chargeId, payment: { reversal: null } },
    _sum: { amountCents: true },
  });
  const releases = applied
    .filter((a) => (a._sum.amountCents ?? 0n) > 0n)
    .map((a) => ({ organizationId, paymentId: a.paymentId, chargeId, amountCents: -a._sum.amountCents! }));
  if (releases.length > 0) await tx.paymentAllocation.createMany({ data: releases });
  return releases.reduce((acc, r) => acc - r.amountCents, 0n);
}

/** Contraasiento de hasta `wanted` (o todo) de lo que los adelantos le aplicaron a una cuota. */
async function releaseAdvanced(
  tx: TenantTransaction, organizationId: string, chargeId: string, wanted: bigint | null,
): Promise<bigint> {
  if (wanted !== null && wanted <= 0n) return 0n;
  const rows = await tx.$queryRaw<{ paymentId: string; releasable: bigint }[]>`
    SELECT v.payment_id AS "paymentId", LEAST(SUM(s.applied_cents), (
        SELECT COALESCE(SUM(a.amount_cents), 0) FROM payment_allocations a
        WHERE a.organization_id = v.organization_id AND a.payment_id = v.payment_id AND a.charge_id = s.charge_id))::bigint AS releasable
    FROM payment_advance_settlements s
    JOIN payment_advances v ON v.organization_id = s.organization_id AND v.id = s.advance_id
    WHERE s.organization_id = ${organizationId}::uuid AND s.charge_id = ${chargeId}::uuid
      AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.payment_id = v.payment_id)
    GROUP BY v.organization_id, v.payment_id, s.charge_id`;
  let released = 0n;
  const releases = [];
  for (const { paymentId, releasable } of rows) {
    const left = wanted === null ? releasable : wanted - released;
    const cents = releasable < left ? releasable : left;
    if (cents <= 0n) continue;
    released += cents;
    releases.push({ organizationId, paymentId, chargeId, amountCents: -cents });
  }
  if (releases.length > 0) await tx.paymentAllocation.createMany({ data: releases });
  return released;
}

const releaseReason = (reason: string, releasedCents: bigint) => releasedCents === 0n
  ? reason
  : `${reason} (lo que ya se había pagado, $ ${releasedCents / 100n},${String(releasedCents % 100n).padStart(2, '0')}, queda para la próxima cuota)`;

async function voidLateFee(
  tx: TenantTransaction, organizationId: string, sourceChargeId: string, reason: string, userId: string,
): Promise<bigint> {
  const fee = await tx.charge.findFirst({ where: { organizationId, sourceChargeId }, select: { id: true } });
  if (!fee) return 0n;
  const releasedCents = await releaseAllocations(tx, organizationId, fee.id);
  const [row] = await tx.$queryRaw<{ outstanding: bigint }[]>`
    SELECT app_charge_outstanding(${organizationId}::uuid, ${fee.id}::uuid) AS outstanding`;
  if (!row || row.outstanding <= 0n) return releasedCents;
  const adjustment = await tx.chargeAdjustment.create({
    data: {
      organizationId, chargeId: fee.id, type: 'VOID', amountCents: row.outstanding, userId,
      reason: releaseReason(`Se anuló la cuota que originó el recargo: ${reason}`, releasedCents),
    },
  });
  await audit(tx, organizationId, { userId, entity: 'charge', entityId: fee.id, action: 'void', after: adjustment });
  return releasedCents;
}
