import { Prisma } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { log } from '../../infrastructure/logging/logger';
import { todayInArgentina } from '../../shared/utils/dates';
import { currentSeason } from '../sports/sports.service';
import { derivedCategory } from './debtors.service';
import { monthBounds } from './billing-months';
import { lateFeeIdsToReview } from './late-fee-review';
import { accountHolders, arDate, chargeLedger, lastNotices, latestPromises, withHashJoins } from './ledger-sql';

/**
 * Inicio del club: lo que hay que resolver hoy y cómo viene el mes, en una sola llamada. Todo se deriva del ledger
 * (regla 1); nada se guarda.
 *
 * Definiciones escritas:
 *  - "La cuota del mes" son las cuotas emitidas en el período de hoy (hora de Argentina), venzan cuando venzan: los
 *    mismos números que da `periodTotals` en la pantalla Cuotas. Los demás cargos van aparte, por su vencimiento.
 *    "Meses anteriores" es todo lo que falta de períodos ya pasados y los demás cargos que vencieron antes del día 1.
 *  - Avance del mes = cobrado de las cuotas del mes ÷ lo que se cobra (importe − descuentos), en porcentaje entero
 *    (mitades hacia arriba). El del mes anterior se mide "a la misma altura": solo cuentan los pagos hechos hasta el
 *    mismo día del mes anterior (si ese mes no tiene el día, hasta el último).
 *  - Atraso de un grupo = lo vencido sin pagar ÷ lo que se facturó y ya venció, en puntos básicos (1 % = 100). Las
 *    disciplinas se ordenan de la de más atraso a la de menos.
 *  - Una categoría está "fuera de lo normal" si tiene al menos {@link OUTLIER_MIN_ENROLLED} inscriptos vigentes y su
 *    atraso es al menos {@link OUTLIER_FACTOR_PERCENT} % del atraso de todo el club Y supera al del club por
 *    {@link OUTLIER_MIN_GAP_BP} puntos básicos o más. Se informan las tres con mayor diferencia.
 *  - Un socio deudor es el que tiene algún cargo vencido sin pagar. Lo que es de la cuenta y no de una persona se le
 *    atribuye como en el padrón (`accountHolders`). Los avisos y el teléfono son de la cuenta. Ver `families.service` para "sin avisar",
 *    "sin teléfono" y "promesa vencida".
 */

export const OUTLIER_MIN_ENROLLED = 5;
export const OUTLIER_FACTOR_PERCENT = 150;
export const OUTLIER_MIN_GAP_BP = 1000;
export const OUTLIER_MAX = 3;

export const OUTLIER_RULE =
  `Categorías con al menos ${OUTLIER_MIN_ENROLLED} inscriptos vigentes cuyo atraso es ${OUTLIER_FACTOR_PERCENT} % o más del atraso ` +
  `del club y lo supera por ${OUTLIER_MIN_GAP_BP / 100} puntos o más. Atraso: lo vencido sin pagar sobre lo facturado que ya venció.`;

/** Porcentaje entero de `part` sobre `whole` (mitades hacia arriba), o `null` si no hay nada que cobrar. */
export function percentOf(part: bigint, whole: bigint): number | null {
  if (whole <= 0n) return null;
  return Number((part * 100n + whole / 2n) / whole);
}

/** Atraso en puntos básicos: vencido sin pagar sobre facturado vencido. */
export function ratioBp(overdue: bigint, billed: bigint): number {
  if (billed <= 0n) return 0;
  return Number((overdue * 10000n + billed / 2n) / billed);
}

export interface RollupInput {
  enrollmentId: string;
  personId: string;
  disciplineId: string;
  disciplineName: string;
  leagueId: string;
  category: string | null;
  active: boolean;
  billed: bigint;
  overdue: bigint;
  monthNet: bigint;
  monthPaid: bigint;
}

export interface DisciplineRow {
  disciplineId: string;
  name: string;
  enrolled: number;
  debtorPeople: number;
  billedCents: bigint;
  overdueCents: bigint;
  overdueRatioBp: number;
  monthPercent: number | null;
}

export interface OutlierRow {
  disciplineId: string;
  disciplineName: string;
  leagueId: string;
  category: string;
  enrolled: number;
  overdueCents: bigint;
  overdueRatioBp: number;
  clubRatioBp: number;
}

/** Resumen por disciplina (de peor a mejor) y categorías fuera de lo normal. Puro: se prueba sin base. */
export function rollup(rows: readonly RollupInput[]): { disciplines: DisciplineRow[]; outliers: OutlierRow[] } {
  const byDiscipline = new Map<string, DisciplineRow & { people: Set<string>; monthNet: bigint; monthPaid: bigint }>();
  const byCategory = new Map<string, OutlierRow & { billed: bigint }>();
  let clubBilled = 0n;
  let clubOverdue = 0n;
  for (const r of rows) {
    const d = byDiscipline.get(r.disciplineId) ?? {
      disciplineId: r.disciplineId, name: r.disciplineName, enrolled: 0, debtorPeople: 0, billedCents: 0n, overdueCents: 0n,
      overdueRatioBp: 0, monthPercent: null, people: new Set<string>(), monthNet: 0n, monthPaid: 0n,
    };
    if (r.active) d.enrolled += 1;
    if (r.overdue > 0n) d.people.add(r.personId);
    d.billedCents += r.billed;
    d.overdueCents += r.overdue;
    d.monthNet += r.monthNet;
    d.monthPaid += r.monthPaid;
    byDiscipline.set(r.disciplineId, d);
    clubBilled += r.billed;
    clubOverdue += r.overdue;

    if (r.category) {
      const key = `${r.disciplineId}|${r.leagueId}|${r.category.toLowerCase()}`;
      const c = byCategory.get(key) ?? {
        disciplineId: r.disciplineId, disciplineName: r.disciplineName, leagueId: r.leagueId, category: r.category,
        enrolled: 0, overdueCents: 0n, overdueRatioBp: 0, clubRatioBp: 0, billed: 0n,
      };
      if (r.active) c.enrolled += 1;
      c.overdueCents += r.overdue;
      c.billed += r.billed;
      byCategory.set(key, c);
    }
  }
  const disciplines = [...byDiscipline.values()]
    .map(({ people, monthNet, monthPaid, ...d }) => ({
      ...d, debtorPeople: people.size, overdueRatioBp: ratioBp(d.overdueCents, d.billedCents), monthPercent: percentOf(monthPaid, monthNet),
    }))
    .sort((a, b) => b.overdueRatioBp - a.overdueRatioBp || (b.overdueCents > a.overdueCents ? 1 : b.overdueCents < a.overdueCents ? -1 : 0)
      || a.name.localeCompare(b.name, 'es'));

  const club = ratioBp(clubOverdue, clubBilled);
  const outliers = [...byCategory.values()]
    .map(({ billed, ...c }) => ({ ...c, overdueRatioBp: ratioBp(c.overdueCents, billed), clubRatioBp: club }))
    .filter((c) => c.enrolled >= OUTLIER_MIN_ENROLLED
      && c.overdueRatioBp * 100 >= c.clubRatioBp * OUTLIER_FACTOR_PERCENT
      && c.overdueRatioBp - c.clubRatioBp >= OUTLIER_MIN_GAP_BP)
    .sort((a, b) => (b.overdueRatioBp - b.clubRatioBp) - (a.overdueRatioBp - a.clubRatioBp)
      || a.disciplineName.localeCompare(b.disciplineName, 'es') || a.category.localeCompare(b.category, 'es'))
    .slice(0, OUTLIER_MAX);
  return { disciplines, outliers };
}

/** Mismo día del mes anterior (o el último de ese mes), `YYYY-MM-DD`. */
export function sameHeightLastMonth(today: string): { first: string; last: string; cutoff: string } {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const day = Number(today.slice(8, 10));
  const prevYear = month === 1 ? year - 1 : year;
  const prevMonth = month === 1 ? 12 : month - 1;
  const { first, last } = monthBounds(prevYear, prevMonth);
  const lastDay = Number(last.slice(8, 10));
  return { first, last, cutoff: `${first.slice(0, 8)}${String(Math.min(day, lastDay)).padStart(2, '0')}` };
}

export async function getClubHome(tx: TenantTransaction, organizationId: string, options: { today?: string } = {}) {
  return withHashJoins(tx, () => home(tx, organizationId, options.today ?? todayInArgentina()));
}

/** Lo que puede tardar el conteo de recargos antes de darse por vencido: el Inicio no lo espera. */
export const LATE_FEE_COUNT_TIMEOUT_MS = 4_000;

type Run = <T>(fn: (tx: TenantTransaction) => Promise<T>, options?: { timeoutMs?: number }) => Promise<T>;

/**
 * El Inicio y, en una transacción aparte, cuántos recargos hay que revisar. Si el conteo falla o demora, la tarjeta
 * llega con `null` y el resto de la pantalla sale igual.
 */
export async function getHomeWithReview(run: Run, organizationId: string, options: { today?: string; countTimeoutMs?: number } = {}) {
  const [data, lateFeesToReview] = await Promise.all([
    run((tx) => getClubHome(tx, organizationId, options)),
    countLateFeesToReview(run, organizationId, options.countTimeoutMs ?? LATE_FEE_COUNT_TIMEOUT_MS),
  ]);
  return { ...data, tasks: { ...data.tasks, lateFeesToReview } };
}

async function countLateFeesToReview(run: Run, organizationId: string, timeoutMs: number): Promise<number | null> {
  try {
    return await run(async (tx) => {
      // La base corta la consulta: el límite de Prisma no la frena.
      await tx.$executeRaw`SELECT set_config('statement_timeout', ${`${timeoutMs}ms`}, true)`;
      return (await lateFeeIdsToReview(tx, organizationId)).length;
    }, { timeoutMs: timeoutMs + 2_000 });
  } catch {
    log({ level: 'warn', msg: 'late-fee review count failed', club_id: organizationId });
    return null;
  }
}

async function home(tx: TenantTransaction, organizationId: string, today: string) {
  const org = Prisma.sql`${organizationId}::uuid`;
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const cur = monthBounds(year, month);
  const prev = sameHeightLastMonth(today);
  const seasonId = (await currentSeason(tx, organizationId, today))?.id ?? null;

  // Una sola pasada por el ledger: una fila 'H' con los totales del club, una 'E' por inscripción (y una más para la
  // cuota social, con enrollment_id nulo) y una 'A' con lo que se cobró a la cuenta entera, sin socio. Entre 'E' y 'A'
  // está cada cargo una sola vez: la suma de lo vencido es la deuda vencida del club.
  const ledgerRows = await tx.$queryRaw<{
    kind: 'H' | 'E' | 'A'; enrollment_id: string | null;
    cur_net: bigint | null; cur_paid: bigint | null; cur_missing: bigint | null; other_missing: bigint | null; late_missing: bigint | null; before_missing: bigint | null; prev_net: bigint | null;
    debtor_families: number | null; debtor_people: number | null; unnoticed: number | null; no_phone: number | null; promise_overdue: number | null;
    billed: bigint | null; overdue: bigint | null; month_net: bigint | null; month_paid: bigint | null;
    debtors: number | null;
  }[]>`
    WITH holder AS MATERIALIZED (${accountHolders(organizationId, today)}),
    led AS MATERIALIZED (
      SELECT l.*, COALESCE(l.person_id, holder.person_id) AS owner_id, (l.type = 'FEE' AND bp.id IS NOT NULL) AS is_fee, COALESCE(make_date(bp.year, bp.month, 1), l.month_date) AS month_of
      FROM (${chargeLedger(organizationId)}) l
      LEFT JOIN holder ON holder.account_id = l.account_id
      LEFT JOIN billing_periods bp ON bp.organization_id = ${org} AND bp.id = l.billing_period_id),
    m AS (
      SELECT COALESCE(SUM(net) FILTER (WHERE is_fee AND month_of BETWEEN ${cur.first}::date AND ${cur.last}::date), 0)::bigint AS cur_net,
             COALESCE(SUM(paid) FILTER (WHERE is_fee AND month_of BETWEEN ${cur.first}::date AND ${cur.last}::date), 0)::bigint AS cur_paid,
             COALESCE(SUM(outstanding) FILTER (WHERE is_fee AND month_of BETWEEN ${cur.first}::date AND ${cur.last}::date), 0)::bigint AS cur_missing,
             COALESCE(SUM(outstanding) FILTER (WHERE outstanding > 0 AND NOT is_fee AND type <> 'LATE_FEE' AND month_of BETWEEN ${cur.first}::date AND ${cur.last}::date), 0)::bigint AS other_missing,
             COALESCE(SUM(outstanding) FILTER (WHERE outstanding > 0 AND type = 'LATE_FEE' AND month_of BETWEEN ${cur.first}::date AND ${cur.last}::date), 0)::bigint AS late_missing,
             COALESCE(SUM(outstanding) FILTER (WHERE outstanding > 0 AND month_of < ${cur.first}::date), 0)::bigint AS before_missing,
             COALESCE(SUM(net) FILTER (WHERE is_fee AND month_of BETWEEN ${prev.first}::date AND ${prev.last}::date), 0)::bigint AS prev_net
      FROM led),
    late AS (
      SELECT account_id, MAX(due_date) AS latest_due, GREATEST(count(DISTINCT owner_id), 1) AS people FROM led
      WHERE outstanding > 0 AND due_date < ${today}::date GROUP BY account_id),
    st AS (
      SELECT late.people, (a.phone IS NOT NULL AND btrim(a.phone) <> '') AS has_phone,
             (ln.created_at IS NOT NULL AND ${arDate(Prisma.sql`ln.created_at`)} > late.latest_due) AS noticed,
             lp.status AS promise_status
      FROM late
      JOIN accounts a ON a.organization_id = ${org} AND a.id = late.account_id AND a.deleted_at IS NULL
      LEFT JOIN (${lastNotices(organizationId)}) ln ON ln.account_id = a.id
      LEFT JOIN (${latestPromises(organizationId, today)}) lp ON lp.account_id = a.id)
    SELECT 'H'::text AS kind, NULL::uuid AS enrollment_id, m.cur_net, m.cur_paid, m.cur_missing, m.other_missing, m.late_missing, m.before_missing, m.prev_net,
           (SELECT count(*) FROM st)::int AS debtor_families,
           (SELECT COALESCE(SUM(people), 0) FROM st)::int AS debtor_people,
           (SELECT COALESCE(SUM(people), 0) FROM st WHERE has_phone AND NOT noticed)::int AS unnoticed,
           (SELECT COALESCE(SUM(people), 0) FROM st WHERE NOT has_phone)::int AS no_phone,
           (SELECT count(*) FROM st WHERE promise_status = 'OVERDUE')::int AS promise_overdue,
           NULL::bigint AS billed, NULL::bigint AS overdue, NULL::bigint AS month_net, NULL::bigint AS month_paid,
           NULL::int AS debtors
    FROM m
    UNION ALL
    SELECT CASE WHEN enrollment_id IS NULL AND person_id IS NULL THEN 'A' ELSE 'E' END, enrollment_id, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
           COALESCE(SUM(net) FILTER (WHERE net > 0 AND due_date < ${today}::date), 0)::bigint,
           COALESCE(SUM(outstanding) FILTER (WHERE outstanding > 0 AND due_date < ${today}::date), 0)::bigint,
           COALESCE(SUM(net) FILTER (WHERE is_fee AND month_of BETWEEN ${cur.first}::date AND ${cur.last}::date), 0)::bigint,
           COALESCE(SUM(paid) FILTER (WHERE is_fee AND month_of BETWEEN ${cur.first}::date AND ${cur.last}::date), 0)::bigint,
           (count(DISTINCT COALESCE(owner_id, account_id)) FILTER (WHERE outstanding > 0 AND due_date < ${today}::date))::int
    FROM led GROUP BY enrollment_id, (enrollment_id IS NULL AND person_id IS NULL)`;
  const headline = ledgerRows.find((r) => r.kind === 'H')!;
  const perEnrollment = ledgerRows.filter((r) => r.kind === 'E');

  const [prevPaid] = await tx.$queryRaw<{ paid: bigint }[]>`
    SELECT COALESCE(SUM(pa.amount_cents), 0)::bigint AS paid
    FROM payment_allocations pa
    JOIN charges c ON c.organization_id = pa.organization_id AND c.id = pa.charge_id
    JOIN billing_periods bp ON bp.organization_id = c.organization_id AND bp.id = c.billing_period_id
    JOIN payments p ON p.id = pa.payment_id
    WHERE pa.organization_id = ${org} AND c.type = 'FEE' AND make_date(bp.year, bp.month, 1) = ${prev.first}::date
      AND ${arDate(Prisma.sql`p.paid_at`)} <= ${prev.cutoff}::date
      AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.payment_id = pa.payment_id)`;

  const [received] = await tx.$queryRaw<{ received: bigint }[]>`
    SELECT COALESCE(SUM(p.amount_cents), 0)::bigint AS received FROM payments p
    WHERE p.organization_id = ${org} AND ${arDate(Prisma.sql`p.paid_at`)} BETWEEN ${cur.first}::date AND ${cur.last}::date
      AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.payment_id = p.id)`;

  const transfers = await tx.transfer.aggregate({
    where: { organizationId, status: 'PENDING' }, _count: { _all: true }, _sum: { amountCents: true },
  });

  const enrollments = await tx.$queryRaw<{
      id: string; person_id: string; discipline_id: string; discipline_name: string; league_id: string;
      category: string | null; active: boolean;
    }[]>`
      SELECT e.id, e.person_id, e.discipline_id, d.name AS discipline_name, e.league_id, ${derivedCategory(seasonId)} AS category,
             (e.started_on <= ${today}::date AND (e.ended_on IS NULL OR e.ended_on >= ${today}::date)) AS active
      FROM enrollments e
      JOIN people p ON p.organization_id = e.organization_id AND p.id = e.person_id
      JOIN disciplines d ON d.organization_id = e.organization_id AND d.id = e.discipline_id
      WHERE e.organization_id = ${org}`;
  const owed = new Map(perEnrollment.map((r) => [r.enrollment_id, r]));
  const { disciplines, outliers } = rollup(enrollments.map((e) => {
    const o = owed.get(e.id);
    return {
      enrollmentId: e.id, personId: e.person_id, disciplineId: e.discipline_id, disciplineName: e.discipline_name,
      leagueId: e.league_id, category: e.category, active: e.active,
      billed: o?.billed ?? 0n, overdue: o?.overdue ?? 0n, monthNet: o?.month_net ?? 0n, monthPaid: o?.month_paid ?? 0n,
    };
  }));
  const undisciplined = (row: (typeof ledgerRows)[number] | undefined) => ({
    billedCents: row?.billed ?? 0n,
    overdueCents: row?.overdue ?? 0n,
    overdueRatioBp: ratioBp(row?.overdue ?? 0n, row?.billed ?? 0n),
    monthPercent: percentOf(row?.month_paid ?? 0n, row?.month_net ?? 0n),
    debtors: row?.debtors ?? 0,
  });

  const h = headline as { [K in keyof typeof headline]: NonNullable<(typeof headline)[K]> };
  const percent = percentOf(h.cur_paid, h.cur_net);
  const previousPercent = percentOf(prevPaid?.paid ?? 0n, h.prev_net);
  return {
    today,
    month: { year, month },
    tasks: {
      unidentifiedTransfers: { count: transfers._count._all, totalCents: transfers._sum.amountCents ?? 0n },
      overduePromises: h.promise_overdue,
      unnoticedPeople: h.unnoticed,
      noPhonePeople: h.no_phone,
      debtorPeople: h.debtor_people,
      /** Filas de Deudores: quienes comparten cuenta son una sola. */
      debtorFamilies: h.debtor_families,
    },
    progress: {
      percent,
      previousPercent,
      /** Diferencia en puntos contra el mes anterior a la misma altura; null si falta alguno de los dos. */
      deltaPoints: percent !== null && previousPercent !== null ? percent - previousPercent : null,
      chargedCents: h.cur_net,
      previousChargedCents: h.prev_net,
      previousCollectedCents: prevPaid?.paid ?? 0n,
    },
    collection: {
      collectedCents: h.cur_paid,
      missingThisMonthCents: h.cur_missing,
      /** Lo que falta de los cargos del mes que no son cuotas (rifas, matrículas). */
      otherMissingThisMonthCents: h.other_missing,
      missingPreviousMonthsCents: h.before_missing,
      /** Recargos sin pagar de cuotas de este mes: aparte, para no mezclarlos con la cuota del mes. */
      lateFeesMissingThisMonthCents: h.late_missing,
      /** Todo lo que entró en el mes por pagos (incluye lo que pagó atrasos). */
      receivedThisMonthCents: received?.received ?? 0n,
    },
    disciplines,
    /** Cuota social: cargos de un socio sin disciplina. `debtors` son socios. */
    socialFee: undisciplined(owed.get(null)),
    /** Cargos a la cuenta entera, sin socio (cuota familiar, matrícula). `debtors` son socios. */
    accountCharges: undisciplined(ledgerRows.find((r) => r.kind === 'A')),
    outliers,
    outlierRule: OUTLIER_RULE,
  };
}
