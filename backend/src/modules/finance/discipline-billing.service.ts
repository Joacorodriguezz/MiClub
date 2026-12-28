import { randomUUID } from 'node:crypto';
import type { BillingPeriod } from '@prisma/client';
import { analyzeAfterBulk } from '../../infrastructure/database/stats';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { conflict, notFound } from '../../shared/errors/http-error';
import { formatDateOnly } from '../../shared/utils/dates';
import { audit } from '../audit/audit.service';
import { slotKey } from './advances';
import { accountsWithCredit } from './balances.service';
import {
  applyPriceFreeze, cutoffOf, freezeCents, frozenAdvances, frozenSlot, type PriceCutoffs, priceAsOf, type PriceRow,
} from './price-freeze';
import { billsInMonth, isEnrolledIn, monthBounds } from './billing-months';
import { type AppliedDiscount, type BillLine, computeDiscounts, type DiscountValue } from './discounts';
import { getJoinProration } from './collection-rules.service';
import { allocateOpenBalances } from './ledger.service';
import { chargeForJoin, type ProrationDetail, prorationLabel } from './proration';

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
    tx.charge.findFirst({ where: { organizationId, billingPeriodId: periodId, type: 'FEE', personId: { not: null } }, select: { id: true } }),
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
  accountId: string;
}

export async function planDisciplineFees(
  tx: TenantTransaction,
  organizationId: string,
  target: string | QuoteTarget,
  /** Para estas cuotas se usa la lista de precios que regía entonces (precio congelado). */
  cutoffs: PriceCutoffs = new Map(),
): Promise<DisciplineFeePlan> {
  const period = typeof target === 'string'
    ? await tx.billingPeriod.findFirst({ where: { organizationId, id: target } })
    : target;
  if (!period) throw notFound('Período inexistente');
  const periodId = period.id ?? '00000000-0000-0000-0000-000000000000';
  const onlyAccount = typeof target === 'string' ? {} : { accountId: target.accountId };
  const dueDate = formatDateOnly(period.dueDate);
  const { first, last } = monthBounds(period.year, period.month);
  const firstDate = new Date(`${first}T00:00:00.000Z`);
  const lastDate = new Date(`${last}T00:00:00.000Z`);

  const [people, joinedLaterCount, enrollments, prices, existing, scholarships, rules, settings] = await Promise.all([
    tx.person.findMany({
      where: { organizationId, ...onlyAccount, status: 'ACTIVE', joinedOn: { lte: lastDate }, account: { deletedAt: null } },
      select: {
        id: true, accountId: true, firstName: true, lastName: true, categoryId: true, birthDate: true, joinedOn: true,
        account: { select: { name: true } }, category: { select: { name: true } },
      },
    }),
    tx.person.count({
      where: { organizationId, status: 'ACTIVE', joinedOn: { gt: lastDate }, account: { deletedAt: null } },
    }),
    tx.enrollment.findMany({
      where: {
        organizationId, startedOn: { lte: lastDate }, OR: [{ endedOn: null }, { endedOn: { gte: firstDate } }],
        ...(typeof target === 'string' ? {} : { person: { accountId: target.accountId } }),
      },
      select: { id: true, personId: true, disciplineId: true, startedOn: true, endedOn: true, discipline: { select: { name: true } } },
    }),
    // El precio vigente al vencimiento; si todavía no regía, el primero cargado (igual que la emisión por cuenta).
    tx.$queryRaw<{ discipline_id: string | null; category_id: string; amount_cents: bigint; billing_months: number[] | null }[]>`
      SELECT DISTINCT ON (discipline_id, category_id) discipline_id, category_id, amount_cents, billing_months
      FROM category_prices WHERE organization_id = ${organizationId}::uuid
      ORDER BY discipline_id, category_id, (valid_from <= ${dueDate}::date) DESC,
               CASE WHEN valid_from <= ${dueDate}::date THEN valid_from END DESC,
               valid_from ASC, created_at DESC`,
    tx.charge.findMany({
      where: { organizationId, ...onlyAccount, billingPeriodId: periodId, type: 'FEE' },
      select: {
        personId: true, enrollmentId: true, disciplineId: true, accountId: true, amountCents: true,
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

  // Una cuenta que ya tiene su cuota emitida por cuenta (antes de cargar disciplinas) está cobrada: no se le suma otra.
  const billedByAccount = new Set(existing.filter((c) => c.personId === null).map((c) => c.accountId));

  const priceOf = new Map(
    prices.map((p) => [`${p.discipline_id ?? ''}|${p.category_id}`, { cents: p.amount_cents, months: p.billing_months }]),
  );
  const personById = new Map(people.map((p) => [p.id, p]));
  const history = cutoffs.size === 0 ? [] : await priceHistory(tx, organizationId);
  /** El precio de la lista de hoy, o el que regía cuando se adelantó esa cuota. */
  const listPrice = (personId: string, categoryId: string, disciplineId: string | null) => {
    const current = priceOf.get(`${disciplineId ?? ''}|${categoryId}`);
    const cutoff = cutoffs.get(slotKey({ year: period.year, month: period.month, personId, disciplineId }));
    if (!cutoff) return current;
    const rows = history.filter((r) => r.category_id === categoryId && r.discipline_id === disciplineId);
    const old = priceAsOf(rows, cutoff.at, cutoff.dueDate ?? dueDate);
    return old ? { cents: old.amount_cents, months: old.billing_months } : current;
  };
  const startOf = new Map(enrollments.map((e) => [e.id, formatDateOnly(e.startedOn)]));
  const birthOf = (personId: string) => { const b = personById.get(personId)?.birthDate; return b ? formatDateOnly(b) : null; };

  // Lo que ya está emitido cuenta para decidir quién es "segunda disciplina" o "hermano", con su monto real.
  const issuedKeys = new Set<string>();
  const lines: BillLine[] = [];
  for (const c of existing) {
    if (c.personId === null) continue;
    const key = c.enrollmentId ? `e:${c.enrollmentId}` : `s:${c.personId}`;
    issuedKeys.add(key);
    // Una cuota anulada no cuenta para el descuento por hermano ni por dos disciplinas: no es una cuota que se cobre.
    if (c.adjustments.length > 0) continue;
    lines.push({
      key, accountId: c.accountId, personId: c.personId!, disciplineId: c.disciplineId, enrollmentId: c.enrollmentId,
      baseCents: c.amountCents, birthDate: birthOf(c.personId!), startedOn: c.enrollmentId ? (startOf.get(c.enrollmentId) ?? null) : null,
    });
  }

  const missing = new Set<string>();
  let exemptCount = 0;
  let deferredCount = 0;
  const fresh: DisciplineFeeItem[] = [];
  const label = monthLabel(period);
  const consider = (
    person: NonNullable<ReturnType<typeof personById.get>>,
    key: string,
    price: { cents: bigint; months: number[] | null } | undefined,
    missingLabel: string,
    describe: { disciplineId: string | null; disciplineName: string | null; enrollmentId: string | null },
    startedOn: string,
  ) => {
    if (issuedKeys.has(key) || billedByAccount.has(person.accountId)) return;
    if (!price) {
      missing.add(missingLabel);
      return;
    }
    if (!billsInMonth(price.months, period.month)) return;
    const join = chargeForJoin(rule, price.cents, startedOn, period.year, period.month);
    if (join.deferred) {
      // Una disciplina o un tipo de socio gratuito sigue siendo exento, no «desde el mes siguiente».
      if (price.cents === 0n) exemptCount += 1;
      else deferredCount += 1;
      return;
    }
    if (join.cents === 0n) {
      exemptCount += 1;
      return;
    }
    fresh.push({
      key, accountId: person.accountId, accountName: person.account.name, personId: person.id,
      personName: `${person.lastName}, ${person.firstName}`, ...describe,
      concept: `${describe.disciplineName ?? 'Cuota social'} ${label} (${person.firstName}${join.proration ? `, ${prorationLabel(join.proration)}` : ''})`,
      amountCents: join.cents, discounts: [], discountCents: 0n, netCents: join.cents, proration: join.proration,
    });
  };

  for (const person of people) {
    consider(person, `s:${person.id}`, listPrice(person.id, person.categoryId, null), person.category.name, {
      disciplineId: null, disciplineName: null, enrollmentId: null,
    }, formatDateOnly(person.joinedOn));
  }
  // Una persona paga UNA cuota por disciplina y mes. Si se dio de baja y volvió a inscribirse en la misma
  // disciplina dentro del mes, hay dos inscripciones vigentes ese mes (el índice único es por inscripción):
  // se cobra una sola, la más reciente, y ninguna si el mes ya se emitió con la anterior.
  const billedPersonDiscipline = new Set(
    existing.filter((c) => c.enrollmentId && c.disciplineId).map((c) => `${c.personId}|${c.disciplineId}`),
  );
  // Quien se dio de baja y volvió en el mismo mes no es un alta nueva: cuenta el inicio más viejo de ese mes.
  const firstStartOf = new Map<string, string>();
  for (const e of enrollments) {
    const slot = `${e.personId}|${e.disciplineId}`;
    const startedOn = formatDateOnly(e.startedOn);
    const current = firstStartOf.get(slot);
    if (!current || startedOn < current) firstStartOf.set(slot, startedOn);
  }
  const latestFirst = [...enrollments].sort((x, y) => y.startedOn.getTime() - x.startedOn.getTime() || x.id.localeCompare(y.id));
  for (const e of latestFirst) {
    const person = personById.get(e.personId);
    if (!person || !isEnrolledIn({ startedOn: formatDateOnly(e.startedOn), endedOn: e.endedOn && formatDateOnly(e.endedOn) }, period.year, period.month)) {
      continue;
    }
    const slot = `${e.personId}|${e.disciplineId}`;
    if (billedPersonDiscipline.has(slot) && !issuedKeys.has(`e:${e.id}`)) continue;
    billedPersonDiscipline.add(slot);
    consider(person, `e:${e.id}`, listPrice(person.id, person.categoryId, e.disciplineId), `${e.discipline.name} · ${person.category.name}`, {
      disciplineId: e.disciplineId, disciplineName: e.discipline.name, enrollmentId: e.id,
    }, firstStartOf.get(slot)!);
  }
  for (const item of fresh) {
    lines.push({
      key: item.key, accountId: item.accountId, personId: item.personId, disciplineId: item.disciplineId,
      enrollmentId: item.enrollmentId, baseCents: item.amountCents, birthDate: birthOf(item.personId),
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
    alreadyIssuedCount: issuedKeys.size + billedByAccount.size,
    exemptCount,
    joinedLaterCount,
    deferredCount,
    categoriesWithoutPrice: [...missing].sort(),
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
  userId: string,
): Promise<DisciplineIssueResult> {
  // El lock va antes del cálculo: una emisión simultánea ve los cargos de la primera. NO KEY UPDATE y no UPDATE:
  // el trabajo de recargos tiene el lock de la cuenta e inserta un cargo del período (FOR KEY SHARE); con FOR UPDATE
  // los dos se esperaban entre sí.
  await tx.$queryRaw`SELECT id FROM billing_periods WHERE id = ${periodId}::uuid AND organization_id = ${organizationId}::uuid FOR NO KEY UPDATE`;
  const plan = await planDisciplineFees(tx, organizationId, periodId);
  const period = await tx.billingPeriod.findFirst({ where: { organizationId, id: periodId } });
  if (!period) throw notFound('Período inexistente');
  if (period.status === 'CLOSED') throw conflict('El período está cerrado: no se pueden emitir cargos');
  if (plan.categoriesWithoutPrice.length > 0) {
    throw conflict(`Falta cargar el precio de: ${plan.categoriesWithoutPrice.join(', ')}`);
  }
  if (plan.items.length === 0) {
    if (plan.alreadyIssuedCount === 0 && plan.exemptCount === 0 && plan.deferredCount === 0) throw conflict('No hay socios activos con cuota para emitir');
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
  for (const group of chunks(plan.items)) {
    await tx.charge.createMany({
      data: group.map((item) => ({
        id: ids.get(item.key)!, organizationId, accountId: item.accountId, billingPeriodId: period.id, type: 'FEE' as const,
        concept: item.concept, amountCents: item.amountCents, dueDate: period.dueDate, createdByUserId: userId,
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
    const cents = freezeCents(item.netCents, before!.get(item.key) ?? item.netCents, advance.amountCents);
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
        discountCents: result.discountCents,
      },
    });
  }
  return result;
}
