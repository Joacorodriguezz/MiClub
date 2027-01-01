import { randomUUID } from 'node:crypto';
import type { BillingPeriod } from '@prisma/client';
import { analyzeAfterBulk } from '../../infrastructure/database/stats';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { conflict, notFound } from '../../shared/errors/http-error';
import { formatDateOnly } from '../../shared/utils/dates';
import { audit } from '../audit/audit.service';
import { slotKey } from './advances';
import { accountsWithCredit } from './balances.service';
import { clockNow, recordEmission } from './emission-marks';
import {
  applyPriceFreeze, cutoffOf, freezeCents, frozenAdvances, frozenSlot, type PriceCutoffs, priceAsOf, type PriceRow,
} from './price-freeze';
import { monthBounds } from './billing-months';
import { type AppliedDiscount, type BillLine, computeDiscounts, type DiscountValue } from './discounts';
import { getJoinProration } from './collection-rules.service';
import { feeEnrollments, feePeople, feePrices } from './fee-sources';
import { feeKey, freshDisciplineFees, type PriceFor, type Unpriced } from './fresh-fees';
import { allocateOpenBalances } from './ledger.service';
import { type ProrationDetail, prorationLabel } from './proration';

/**
 * Emisión de un período con disciplinas (doc 02). Por cada socio activo:
 *
 * - una **cuota social** (precio de su tipo de socio, sin disciplina), si el mes está entre los
 *   que cobra ese precio; y
 * - una **cuota por cada inscripción** vigente ese mes (precio de su tipo de socio y la
 *   disciplina), si el mes está entre los que cobra ese precio.
 *
 * Un precio en 0 es una disciplina gratuita: no genera cargo (el ledger no admite cargos de
 * cero) y se cuenta en `exemptCount`. Un tipo de socio SIN precio para algo que cobraría
 * bloquea la emisión: "toda disciplina cobra", aunque sea cero.
 *
 * Los descuentos (multidisciplina, hermano, becas) se asientan como ajustes visibles de cada
 * cargo, con su motivo; el cargo conserva el precio base. Ver `discounts.ts`.
 *
 * El mes del alta (del socio para la cuota social, de la inscripción para la disciplina) sigue la regla del club
 * (`proration.ts`): el precio base del cargo ya sale prorrateado y los descuentos se calculan sobre él.
 *
 * La emisión es idempotente: un cargo por inscripción y período, y uno por socio y período
 * para la cuota social (índices únicos parciales). Reemitir no toca lo ya emitido y puede
 * sumar lo que faltaba (una inscripción nueva del mes). Una emisión simultánea espera a la
 * primera: el período se bloquea antes de calcular.
 */

export interface DisciplineFeeItem {
  /** `e:<inscripción>` o `s:<socio>`. */
  key: string;
  accountId: string;
  accountName: string;
  personId: string;
  personName: string;
  disciplineId: string | null;
  disciplineName: string | null;
  enrollmentId: string | null;
  concept: string;
  /** Precio base: es el monto del cargo y no cambia. */
  amountCents: bigint;
  discounts: AppliedDiscount[];
  discountCents: bigint;
  /** Lo que se cobra: base − descuentos. Nunca negativo. */
  netCents: bigint;
  /** Si el precio base es proporcional por el alta a mitad de mes. */
  proration: ProrationDetail | null;
}

export interface DisciplineFeePlan {
  mode: 'DISCIPLINES';
  items: DisciplineFeeItem[];
  /** Suma de los precios base de lo que se emitiría. Es lo que confirma `expectedTotalCents`. */
  totalCents: bigint;
  discountCents: bigint;
  netCents: bigint;
  /** Cuotas del período que ya estaban emitidas. */
  alreadyIssuedCount: number;
  /** Cuotas en cero (disciplinas gratuitas, tipos de socio exentos): no generan cargo. */
  exemptCount: number;
  /** Socios activos que ingresaron después de ese mes: no se les cobra. */
  joinedLaterCount: number;
  /** Cuotas que se cobran recién desde el mes siguiente al alta. */
  deferredCount: number;
  /** Precios que faltan cargar (tipo de socio, o disciplina · tipo de socio): bloquean la emisión. */
  categoriesWithoutPrice: string[];
  unpriced: Unpriced[];
}

/** El club cobra por disciplinas desde que tiene al menos una. Si no, rige la emisión por cuenta. */
export async function usesDisciplines(tx: TenantTransaction, organizationId: string): Promise<boolean> {
  return (await tx.discipline.count({ where: { organizationId, deletedAt: null } })) > 0;
}

export type BillingMode = 'DISCIPLINES' | 'ACCOUNT';

/**
 * Cómo se completa un período. Un período que ya tiene cuotas sigue como se emitió, aunque el club haya activado su
 * primera disciplina o dado de baja la última después: así se completa para quien quedó sin cobrar sin cobrarle dos
 * veces a nadie y sin conflicto. Uno vacío usa el modo actual del club (`usesDisciplines`).
 */
export async function billingModeOf(tx: TenantTransaction, organizationId: string, periodId: string): Promise<BillingMode> {
  const [byPerson, byAccount] = await Promise.all([
    tx.charge.findFirst({ where: { organizationId, billingPeriodId: periodId, type: 'FEE', personId: { not: null }, memberIds: { isEmpty: true } }, select: { id: true } }),
    tx.charge.findFirst({ where: { organizationId, billingPeriodId: periodId, type: 'FEE', personId: null }, select: { id: true } }),
  ]);
  if (byPerson) return 'DISCIPLINES';
  if (byAccount) return 'ACCOUNT';
  return (await usesDisciplines(tx, organizationId)) ? 'DISCIPLINES' : 'ACCOUNT';
}

const valueOf = (r: { valueType: 'PERCENT' | 'FIXED'; percentBp: number | null; fixedCents: bigint | null }): DiscountValue =>
  r.valueType === 'PERCENT' ? { valueType: 'PERCENT', percentBp: r.percentBp! } : { valueType: 'FIXED', fixedCents: r.fixedCents! };

const monthLabel = (period: { year: number; month: number }) =>
  `${String(period.month).padStart(2, '0')}/${period.year}`;

/** Un mes que se cotiza para una cuenta antes de emitirlo (adelanto de cuotas). `id` null si no hay período. */
export interface QuoteTarget {
  id: string | null;
  year: number;
  month: number;
  dueDate: Date;
  /** Sin cuenta, el mes de todo el club. */
  accountId?: string;
}

export async function planDisciplineFees(
  tx: TenantTransaction,
  organizationId: string,
  target: string | QuoteTarget,
  /** Para estas cuotas se usa la lista de precios que regía entonces (precio congelado). */
  cutoffs: PriceCutoffs = new Map(),
  /** Cargos que se calculan como si no estuvieran emitidos. */
  skipCharges: string[] = [],
): Promise<DisciplineFeePlan> {
  const period = typeof target === 'string'
    ? await tx.billingPeriod.findFirst({ where: { organizationId, id: target } })
    : target;
  if (!period) throw notFound('Período inexistente');
  const periodId = period.id ?? '00000000-0000-0000-0000-000000000000';
  const accountId = typeof target === 'string' ? undefined : target.accountId;
  const onlyAccount = accountId ? { accountId } : {};
  const dueDate = formatDateOnly(period.dueDate);
  const { first, last } = monthBounds(period.year, period.month);
  const firstDate = new Date(`${first}T00:00:00.000Z`);
  const lastDate = new Date(`${last}T00:00:00.000Z`);

  const [people, enrollments, prices, existing, scholarships, rules, settings] = await Promise.all([
    feePeople(tx, organizationId, accountId),
    feeEnrollments(tx, organizationId, first, last, accountId),
    feePrices(tx, organizationId, dueDate),
    tx.charge.findMany({
      where: {
        organizationId, billingPeriodId: periodId, type: 'FEE', id: { notIn: skipCharges },
        // Una cuota por cuenta de otra cuenta puede cubrir a quien hoy está en esta.
        ...(accountId ? { OR: [onlyAccount, { personId: null }] } : {}),
      },
      select: {
        personId: true, enrollmentId: true, disciplineId: true, accountId: true, amountCents: true, memberIds: true,
        adjustments: { where: { type: 'VOID' }, select: { id: true } },
      },
    }),
    tx.scholarship.findMany({
      where: { organizationId, revokedAt: null, validFrom: { lte: lastDate }, OR: [{ validTo: null }, { validTo: { gte: firstDate } }] },
    }),
    tx.discountRule.findMany({ where: { organizationId, active: true } }),
    tx.billingSettings.findUnique({ where: { organizationId } }),
  ]);
  const rule = await getJoinProration(tx, organizationId);

  const birthOf = new Map(people.filter((p) => p.joinedOn <= last).map((p) => [p.id, p.birthDate]));
  const startOf = new Map(enrollments.map((e) => [e.id, e.startedOn]));
  const history = cutoffs.size === 0 ? [] : await priceHistory(tx, organizationId);
  /** Si esa cuota se adelantó con precio congelado, la lista que regía entonces. */
  const priceFor: PriceFor = (person, disciplineId, current) => {
    const cutoff = cutoffs.get(slotKey({ year: period.year, month: period.month, personId: person.id, disciplineId }));
    if (!cutoff) return current;
    const rows = history.filter((r) => r.category_id === person.categoryId && r.discipline_id === disciplineId);
    const old = priceAsOf(rows, cutoff.at, cutoff.dueDate ?? dueDate);
    return old ? { disciplineId, categoryId: person.categoryId, cents: old.amount_cents, months: old.billing_months } : current;
  };

  // Lo que ya está emitido cuenta para decidir quién es "segunda disciplina" o "hermano", con su monto real.
  const lines: BillLine[] = [];
  for (const c of existing) {
    // Una cuota anulada no cuenta para el descuento por hermano ni por dos disciplinas: no es una cuota que se cobre.
    if (c.personId === null || c.adjustments.length > 0) continue;
    lines.push({
      key: feeKey(c), accountId: c.accountId, personId: c.personId, disciplineId: c.disciplineId, enrollmentId: c.enrollmentId,
      baseCents: c.amountCents, birthDate: birthOf.get(c.personId) ?? null, startedOn: c.enrollmentId ? (startOf.get(c.enrollmentId) ?? null) : null,
    });
  }

  const label = monthLabel(period);
  const { fees, exemptCount, deferredCount, categoriesWithoutPrice, alreadyIssuedCount, unpriced } =
    freshDisciplineFees({ period, people, enrollments, prices, issued: existing, rule, priceFor });
  const fresh: DisciplineFeeItem[] = fees.map(({ person, cents, proration, ...fee }) => ({
    ...fee, accountId: person.accountId, accountName: person.accountName, personId: person.id,
    personName: `${person.lastName}, ${person.firstName}`,
    concept: `${fee.disciplineName ?? 'Cuota social'} ${label} (${person.firstName}${proration ? `, ${prorationLabel(proration)}` : ''})`,
    amountCents: cents, discounts: [], discountCents: 0n, netCents: cents, proration,
  }));
  for (const item of fresh) {
    lines.push({
      key: item.key, accountId: item.accountId, personId: item.personId, disciplineId: item.disciplineId,
      enrollmentId: item.enrollmentId, baseCents: item.amountCents, birthDate: birthOf.get(item.personId) ?? null,
      startedOn: item.enrollmentId ? (startOf.get(item.enrollmentId) ?? null) : null,
    });
  }

  const multi = rules.find((r) => r.kind === 'MULTI_DISCIPLINE');
  const sibling = rules.find((r) => r.kind === 'SIBLING');
  const discounts = computeDiscounts({
    lines,
    multiDiscipline: multi ? { id: multi.id, kind: 'MULTI_DISCIPLINE' as const, ...valueOf(multi) } : null,
    sibling: sibling ? { id: sibling.id, kind: 'SIBLING' as const, scope: sibling.siblingScope!, ...valueOf(sibling) } : null,
    scholarships: scholarships.map((s) => ({
      id: s.id, personId: s.personId, disciplineId: s.disciplineId, reason: s.reason, ...valueOf(s),
    })),
    stack: settings?.stackDiscounts ?? false,
  });

  let discountCents = 0n;
  for (const item of fresh) {
    item.discounts = discounts.get(item.key) ?? [];
    item.discountCents = item.discounts.reduce((acc, d) => acc + d.cents, 0n);
    item.netCents = item.amountCents - item.discountCents;
    discountCents += item.discountCents;
  }
  fresh.sort((a, b) => a.accountName.localeCompare(b.accountName, 'es') || a.personName.localeCompare(b.personName, 'es')
    || (a.disciplineName ?? '').localeCompare(b.disciplineName ?? '', 'es'));
  const totalCents = fresh.reduce((acc, i) => acc + i.amountCents, 0n);
  return {
    mode: 'DISCIPLINES',
    items: fresh,
    totalCents,
    discountCents,
    netCents: totalCents - discountCents,
    alreadyIssuedCount,
    exemptCount,
    joinedLaterCount: people.filter((p) => p.joinedOn > last).length,
    deferredCount,
    categoriesWithoutPrice,
    unpriced,
  };
}

export interface DisciplineIssueResult {
  period: BillingPeriod;
  createdCount: number;
  skippedCount: number;
  discountCount: number;
  discountCents: bigint;
  totalCents: bigint;
  allocatedCount: number;
}

const CHUNK = 1000;
const chunks = <T>(list: T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
  return out;
};

/** Toda la lista de precios, con cuándo se cargó cada fila. */
export const priceHistory = (tx: TenantTransaction, organizationId: string) =>
  tx.$queryRaw<(PriceRow & { discipline_id: string | null; category_id: string })[]>`
    SELECT discipline_id, category_id, amount_cents, billing_months, valid_from::text AS valid_from, created_at
    FROM category_prices WHERE organization_id = ${organizationId}::uuid`;

/**
 * Emite el período. `expectedTotalCents` es el total de precios base que vio quien confirma: si
 * el padrón, las inscripciones o los precios cambiaron en el medio, no se emite.
 */
export async function issueDisciplineFees(
  tx: TenantTransaction,
  organizationId: string,
  periodId: string,
  expectedTotalCents: bigint | null,
  userId: string | null,
  /** La emisión automática: por tandas, y emite lo que puede aunque falte un precio. */
  auto?: { accountIds: ReadonlySet<string>; chargeDueDate: Date },
): Promise<DisciplineIssueResult> {
  // El lock va antes del cálculo: una emisión simultánea ve los cargos de la primera. NO KEY UPDATE y no UPDATE:
  // el trabajo de recargos tiene el lock de la cuenta e inserta un cargo del período (FOR KEY SHARE); con FOR UPDATE
  // los dos se esperaban entre sí.
  await tx.$queryRaw`SELECT id FROM billing_periods WHERE id = ${periodId}::uuid AND organization_id = ${organizationId}::uuid FOR NO KEY UPDATE`;
  const plan = await planDisciplineFees(tx, organizationId, periodId);
  const period = await tx.billingPeriod.findFirst({ where: { organizationId, id: periodId } });
  if (!period) throw notFound('Período inexistente');
  if (period.status === 'CLOSED') throw conflict('El período está cerrado: no se pueden emitir cargos');
  if (auto) plan.items = plan.items.filter((i) => auto.accountIds.has(i.accountId));
  else if (plan.categoriesWithoutPrice.length > 0) {
    throw conflict(`Falta cargar el precio de: ${plan.categoriesWithoutPrice.join(', ')}`);
  }
  if (plan.items.length === 0) {
    if (!auto && plan.alreadyIssuedCount === 0 && plan.exemptCount === 0 && plan.deferredCount === 0) throw conflict('No hay socios activos con cuota para emitir');
  } else if (expectedTotalCents !== null && plan.totalCents !== expectedTotalCents) {
    throw conflict('El padrón, las inscripciones o los precios cambiaron desde el resumen. Revisalo de nuevo antes de emitir');
  }

  const accountIds = [...new Set(plan.items.map((i) => i.accountId))];
  await tx.$queryRaw`SELECT 1 AS locked FROM app_lock_ledger_accounts(${accountIds}::uuid[])`;

  // Antes de crear los cargos: la misma familia de hoy, con la lista de cuando se adelantó.
  const frozen = new Map((await frozenAdvances(tx, organizationId, period)).map((a) => [frozenSlot(a), a]));
  const before = frozen.size === 0 ? null : new Map((await planDisciplineFees(
    tx, organizationId, periodId, new Map([...frozen].map(([slot, a]) => [slot, cutoffOf(a)])),
  )).items.map((i) => [i.key, i.netCents]));

  const ids = new Map(plan.items.map((item) => [item.key, randomUUID()]));
  const startedAt = await clockNow(tx);
  for (const group of chunks(plan.items)) {
    await tx.charge.createMany({
      data: group.map((item) => ({
        id: ids.get(item.key)!, createdAt: startedAt, organizationId, accountId: item.accountId, billingPeriodId: period.id, type: 'FEE' as const,
        concept: item.concept, amountCents: item.amountCents, dueDate: auto?.chargeDueDate ?? period.dueDate, createdByUserId: userId,
        personId: item.personId, disciplineId: item.disciplineId, enrollmentId: item.enrollmentId,
      })),
      skipDuplicates: true,
    });
  }
  // Los índices únicos parciales descartan lo que ya existía: solo los cargos que se crearon llevan ajustes.
  const created = new Set<string>();
  for (const group of chunks([...ids.values()])) {
    for (const c of await tx.charge.findMany({ where: { organizationId, id: { in: group } }, select: { id: true } })) created.add(c.id);
  }
  const adjustments = plan.items.filter((i) => created.has(ids.get(i.key)!)).flatMap((item) =>
    item.discounts.map((d) => ({
      organizationId, chargeId: ids.get(item.key)!, type: 'DISCOUNT' as const, amountCents: d.cents, reason: d.reason,
      userId, kind: d.kind, discountRuleId: d.ruleId, scholarshipId: d.scholarshipId,
    })));
  for (const group of chunks(adjustments)) await tx.chargeAdjustment.createMany({ data: group });

  await applyPriceFreeze(tx, organizationId, plan.items.flatMap((item) => {
    const chargeId = ids.get(item.key)!;
    const advance = frozen.get(slotKey({ year: period.year, month: period.month, personId: item.personId, disciplineId: item.disciplineId }));
    if (!advance || !created.has(chargeId)) return [];
    const cents = freezeCents(item.netCents, before!.get(item.key) ?? item.netCents);
    return cents > 0n ? [{ chargeId, advanceId: advance.id, cents }] : [];
  }), userId);

  const issuedPeriod = period.status === 'OPEN'
    ? await tx.billingPeriod.update({ where: { id: period.id, organizationId }, data: { status: 'ISSUED', issuedAt: new Date(), issuedByUserId: userId } })
    : period;
  const allocations = await allocateOpenBalances(tx, organizationId, await accountsWithCredit(tx, organizationId, accountIds));

  // Una emisión masiva deja las tablas sin estadísticas: la consulta de deudores no tiene que pagarlo.
  await analyzeAfterBulk(tx, created.size + adjustments.length);

  const createdItems = plan.items.filter((i) => created.has(ids.get(i.key)!));
  const result = {
    period: issuedPeriod,
    createdCount: created.size,
    skippedCount: plan.items.length - created.size + plan.alreadyIssuedCount,
    discountCount: adjustments.length,
    discountCents: adjustments.reduce((acc, a) => acc + a.amountCents, 0n),
    totalCents: createdItems.reduce((acc, i) => acc + i.amountCents, 0n),
    allocatedCount: allocations.length,
  };
  if (result.createdCount > 0) {
    await audit(tx, organizationId, {
      userId, entity: 'billing_period', entityId: periodId, action: 'issue',
      after: {
        createdCount: result.createdCount, totalCents: result.totalCents, discountCount: result.discountCount,
        discountCents: result.discountCents, ...(auto ? { automatic: true } : {}),
      },
    });
    await recordEmission(tx, organizationId, periodId, userId, startedAt);
  }
  return result;
}
