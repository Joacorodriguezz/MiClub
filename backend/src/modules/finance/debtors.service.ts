import { Prisma } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { badRequest } from '../../shared/errors/http-error';
import { todayInArgentina } from '../../shared/utils/dates';
import { currentSeason } from '../sports/sports.service';

/**
 * Consulta de deudores por disciplina, liga, categoría deportiva y año de nacimiento, y
 * resumen para el panel. Todo derivado del ledger (regla 1): lo que falta de cada cargo es
 * importe − ajustes − aplicaciones de pagos no revertidos (misma cuenta que
 * `app_charge_outstanding`).
 *
 * Sin N+1: la consulta principal agrega el ledger por socio una sola vez, y las inscripciones
 * de la página se traen juntas con una segunda consulta. Paginado por cursor (keyset), no por
 * offset, para que la página 40 cueste lo mismo que la primera.
 *
 * Solo cuenta los cargos con socio (los emitidos por disciplinas). La deuda de las cuentas
 * anteriores a las disciplinas sigue en `/accounts`.
 */

export type DebtorSort = 'debt' | 'months' | 'name' | 'oldest';

export interface DebtorFilter {
  disciplineId?: string;
  leagueId?: string;
  /** Nombre de la categoría deportiva (sin distinguir mayúsculas): el mismo nombre puede ser otro año según la liga. */
  category?: string;
  birthYear?: number;
  /** Temporada con la que se deriva la categoría. Por defecto, la vigente. */
  seasonId?: string;
  /** Meses con deuda vencida como mínimo. Por defecto 1: todo el que debe algo vencido. */
  minMonthsOwed?: number;
  search?: string;
  sort?: DebtorSort;
  cursor?: string;
  limit?: number;
}

export interface DebtorRow {
  personId: string;
  accountId: string;
  accountName: string;
  name: string;
  dni: string | null;
  status: string;
  birthYear: number | null;
  debtCents: bigint;
  overdueCents: bigint;
  /** Meses (períodos) con deuda vencida. */
  monthsOwed: number;
  oldestDueDate: string | null;
  enrollments: { id: string; disciplineName: string; leagueName: string; category: string | null; active: boolean }[];
}

/**
 * Lo que falta de cada cargo con socio, derivado del ledger. Ajustes y aplicaciones se agregan UNA vez por
 * club y se unen por cargo (hash join). Ver `withHashJoins`.
 */
const outstandingCharges = (organizationId: string, extra: Prisma.Sql) => Prisma.sql`
  SELECT c.person_id, c.enrollment_id, c.billing_period_id, c.due_date,
         c.amount_cents - COALESCE(d.total, 0) - COALESCE(a.total, 0) AS outstanding
  FROM charges c
  LEFT JOIN (SELECT charge_id, SUM(amount_cents) AS total FROM charge_adjustments
             WHERE organization_id = ${organizationId}::uuid GROUP BY charge_id) d ON d.charge_id = c.id
  LEFT JOIN (SELECT pa.charge_id, SUM(pa.amount_cents) AS total FROM payment_allocations pa
             WHERE pa.organization_id = ${organizationId}::uuid
               AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.payment_id = pa.payment_id)
             GROUP BY pa.charge_id) a ON a.charge_id = c.id
  WHERE c.organization_id = ${organizationId}::uuid AND c.person_id IS NOT NULL ${extra}`;

/**
 * Corre `fn` sin loops anidados. Estas consultas cruzan agregados de todo el club contra los cargos: con las
 * estadísticas al día el planificador usa hash joins (decenas de ms), pero justo después de una importación, de
 * una emisión masiva o del seed no hay estadísticas, estima 1 fila de cada lado, elige un loop anidado y
 * recalcula el agregado completo por cada cargo: segundos con 1.800 socios y minutos con 5.000. Apagar el loop
 * anidado hace que el plan sea el bueno con o sin estadísticas. Vale para el resto de la transacción de la
 * consulta (la API abre una por pedido); se vuelve a prender al terminar.
 */
async function withHashJoins<T>(tx: TenantTransaction, fn: () => Promise<T>): Promise<T> {
  await tx.$executeRaw`SET LOCAL enable_nestloop = off`;
  try {
    return await fn();
  } finally {
    // Si la consulta abortó la transacción este SET también falla: no tiene que tapar el error original.
    await tx.$executeRaw`SET LOCAL enable_nestloop = on`.catch(() => undefined);
  }
}

/** Categoría deportiva de una inscripción en una temporada: la excepción manual, o la derivada del año de nacimiento. */
const derivedCategory = (seasonId: string | null) =>
  seasonId === null
    ? Prisma.sql`NULL::text`
    : Prisma.sql`COALESCE(
        (SELECT x.name FROM category_equivalences x WHERE x.organization_id = e.organization_id
           AND x.id = e.exception_equivalence_id AND x.season_id = ${seasonId}::uuid AND x.status = 'CONFIRMED'),
        (SELECT x.name FROM category_equivalences x WHERE x.organization_id = e.organization_id
           AND x.league_id = e.league_id AND x.season_id = ${seasonId}::uuid AND x.status = 'CONFIRMED'
           AND EXTRACT(YEAR FROM p.birth_date)::int BETWEEN x.birth_year_from AND x.birth_year_to LIMIT 1))`;

const plain = (column: Prisma.Sql, like: string) =>
  Prisma.sql`translate(lower(${column}), 'áéíóúüñ', 'aeiouun') LIKE translate(lower(${like}), 'áéíóúüñ', 'aeiouun')`;

interface Cursor {
  /** Valor de orden, como texto. */
  v: string;
  id: string;
}

function decodeCursor(raw: string): Cursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Cursor;
    if (typeof parsed.v === 'string' && typeof parsed.id === 'string') return parsed;
  } catch {
    // cae al error de abajo
  }
  throw badRequest('cursor inválido');
}

const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString('base64url');

const MAX_LIMIT = 200;

export const listDebtors = (
  tx: TenantTransaction,
  organizationId: string,
  filter: DebtorFilter = {},
  today: string = todayInArgentina(),
) => withHashJoins(tx, () => debtorsPage(tx, organizationId, filter, today));

async function debtorsPage(
  tx: TenantTransaction,
  organizationId: string,
  filter: DebtorFilter,
  today: string,
): Promise<{ total: number; seasonId: string | null; debtors: DebtorRow[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(filter.limit ?? 50, 1), MAX_LIMIT);
  const sort: DebtorSort = filter.sort ?? 'debt';
  const seasonId = filter.seasonId ?? (await currentSeason(tx, organizationId, today))?.id ?? null;
  const byEnrollment = Boolean(filter.leagueId || filter.category);

  const chargeScope: Prisma.Sql[] = [];
  if (filter.disciplineId) chargeScope.push(Prisma.sql`AND c.discipline_id = ${filter.disciplineId}::uuid`);
  if (byEnrollment) chargeScope.push(Prisma.sql`AND c.enrollment_id IN (SELECT id FROM enr)`);

  const enrWhere: Prisma.Sql[] = [Prisma.sql`e.organization_id = ${organizationId}::uuid`];
  if (filter.disciplineId) enrWhere.push(Prisma.sql`e.discipline_id = ${filter.disciplineId}::uuid`);
  if (filter.leagueId) enrWhere.push(Prisma.sql`e.league_id = ${filter.leagueId}::uuid`);
  const enrCte = byEnrollment
    ? Prisma.sql`enr AS MATERIALIZED (
        SELECT e.id FROM enrollments e
        JOIN people p ON p.organization_id = e.organization_id AND p.id = e.person_id
        WHERE ${Prisma.join(enrWhere, ' AND ')}
          ${filter.category ? Prisma.sql`AND lower(${derivedCategory(seasonId)}) = lower(${filter.category})` : Prisma.empty}),`
    : Prisma.empty;

  const where: Prisma.Sql[] = [Prisma.sql`agg.months >= ${filter.minMonthsOwed ?? 1}`];
  if (filter.birthYear) where.push(Prisma.sql`EXTRACT(YEAR FROM p.birth_date)::int = ${filter.birthYear}`);
  for (const word of (filter.search ?? '').split(/\s+/).filter(Boolean).slice(0, 5)) {
    const like = `%${word.replace(/[\\%_]/g, '\\$&')}%`;
    where.push(Prisma.sql`(${plain(Prisma.sql`p.first_name || ' ' || p.last_name`, like)} OR p.dni LIKE ${like})`);
  }

  // Cada orden usa una sola dirección en todas sus columnas para que el cursor sea una comparación de filas.
  const order = {
    debt: { key: Prisma.sql`agg.overdue`, cast: 'bigint', dir: 'DESC' },
    months: { key: Prisma.sql`agg.months`, cast: 'int', dir: 'DESC' },
    name: { key: Prisma.sql`lower(p.last_name || ' ' || p.first_name)`, cast: 'text', dir: 'ASC' },
    oldest: { key: Prisma.sql`to_char(agg.oldest, 'YYYY-MM-DD')`, cast: 'text', dir: 'ASC' },
  }[sort];
  const cursor = filter.cursor ? decodeCursor(filter.cursor) : null;
  const cursorWhere = cursor
    ? Prisma.sql`WHERE (r.sort_key::${Prisma.raw(order.cast)}, r.person_id) ${Prisma.raw(order.dir === 'DESC' ? '<' : '>')}
        (${cursor.v}::${Prisma.raw(order.cast)}, ${cursor.id}::uuid)`
    : Prisma.empty;

  const rows = await tx.$queryRaw<{
    person_id: string; account_id: string; account_name: string; first_name: string; last_name: string; dni: string | null;
    status: string; birth_year: number | null; debt: bigint; overdue: bigint; months: number; oldest: string | null;
    sort_key: string; total: number;
  }[]>`
    WITH ${enrCte}
    oc AS MATERIALIZED (${outstandingCharges(organizationId, chargeScope.length > 0 ? Prisma.join(chargeScope, ' ') : Prisma.empty)}),
    agg AS MATERIALIZED (
      SELECT person_id,
             (SUM(outstanding) FILTER (WHERE outstanding > 0))::bigint AS debt,
             (SUM(outstanding) FILTER (WHERE outstanding > 0 AND due_date < ${today}::date))::bigint AS overdue,
             (COUNT(DISTINCT billing_period_id) FILTER (WHERE outstanding > 0 AND due_date < ${today}::date))::int AS months,
             MIN(due_date) FILTER (WHERE outstanding > 0 AND due_date < ${today}::date) AS oldest
      FROM oc GROUP BY person_id
      HAVING COUNT(*) FILTER (WHERE outstanding > 0 AND due_date < ${today}::date) > 0),
    r AS (
      SELECT p.id AS person_id, p.account_id, acc.name AS account_name, p.first_name, p.last_name, p.dni, p.status::text AS status,
             EXTRACT(YEAR FROM p.birth_date)::int AS birth_year, agg.debt, agg.overdue, agg.months,
             to_char(agg.oldest, 'YYYY-MM-DD') AS oldest, (${order.key})::text AS sort_key,
             (count(*) OVER ())::int AS total
      FROM agg
      JOIN people p ON p.organization_id = ${organizationId}::uuid AND p.id = agg.person_id
      JOIN accounts acc ON acc.organization_id = p.organization_id AND acc.id = p.account_id
      WHERE ${Prisma.join(where, ' AND ')})
    SELECT * FROM r ${cursorWhere}
    ORDER BY r.sort_key::${Prisma.raw(order.cast)} ${Prisma.raw(order.dir)}, r.person_id ${Prisma.raw(order.dir)}
    LIMIT ${limit + 1}`;

  const page = rows.slice(0, limit);
  const more = rows.length > limit;
  const last = page[page.length - 1];

  const enrollments = page.length === 0 ? [] : await tx.$queryRaw<{
    person_id: string; id: string; discipline_name: string; league_name: string; category: string | null; active: boolean;
  }[]>`
    SELECT e.person_id, e.id, d.name AS discipline_name, l.name AS league_name, ${derivedCategory(seasonId)} AS category,
           (e.ended_on IS NULL OR e.ended_on >= ${today}::date) AS active
    FROM enrollments e
    JOIN people p ON p.organization_id = e.organization_id AND p.id = e.person_id
    JOIN disciplines d ON d.organization_id = e.organization_id AND d.id = e.discipline_id
    JOIN leagues l ON l.organization_id = e.organization_id AND l.id = e.league_id
    WHERE e.organization_id = ${organizationId}::uuid AND e.person_id = ANY(${page.map((r) => r.person_id)}::uuid[])
    ORDER BY d.name, e.started_on`;
  const byPerson = new Map<string, DebtorRow['enrollments']>();
  for (const e of enrollments) {
    byPerson.set(e.person_id, [
      ...(byPerson.get(e.person_id) ?? []),
      { id: e.id, disciplineName: e.discipline_name, leagueName: e.league_name, category: e.category, active: e.active },
    ]);
  }

  return {
    total: rows[0]?.total ?? 0,
    seasonId,
    debtors: page.map((r) => ({
      personId: r.person_id, accountId: r.account_id, accountName: r.account_name,
      name: `${r.last_name}, ${r.first_name}`, dni: r.dni, status: r.status, birthYear: r.birth_year,
      debtCents: r.debt, overdueCents: r.overdue, monthsOwed: r.months, oldestDueDate: r.oldest,
      enrollments: byPerson.get(r.person_id) ?? [],
    })),
    nextCursor: more && last ? encodeCursor({ v: last.sort_key, id: last.person_id }) : null,
  };
}

export interface DisciplineSummaryRow {
  disciplineId: string;
  disciplineName: string;
  leagueId: string;
  leagueName: string;
  /** Null si la tabla de la temporada no cubre el año de nacimiento o no está confirmada. */
  category: string | null;
  enrolled: number;
  debtors: number;
  overdueCents: bigint;
  debtCents: bigint;
}

/**
 * Resumen para el panel: por disciplina, liga y categoría deportiva, cuántos socios hay inscriptos,
 * cuántos deben algo vencido y cuánto. La deuda de una inscripción dada de baja sigue contando.
 */
export const disciplineSummary = (
  tx: TenantTransaction,
  organizationId: string,
  options: { seasonId?: string; today?: string } = {},
) => withHashJoins(tx, () => summaryByDiscipline(tx, organizationId, options));

async function summaryByDiscipline(
  tx: TenantTransaction,
  organizationId: string,
  options: { seasonId?: string; today?: string },
) {
  const today = options.today ?? todayInArgentina();
  const seasonId = options.seasonId ?? (await currentSeason(tx, organizationId, today))?.id ?? null;
  // Dos consultas simples y el armado en memoria, en vez de un join entre el padrón y el ledger agregado:
  // ninguna consulta cruza dos conjuntos grandes (y corren sin loops anidados, ver `withHashJoins`).
  const [enrollments, perEnrollment] = await Promise.all([
    tx.$queryRaw<{
      id: string; person_id: string; discipline_id: string; discipline_name: string; league_id: string; league_name: string;
      category: string | null; active: boolean;
    }[]>`
      SELECT e.id, e.person_id, e.discipline_id, d.name AS discipline_name, e.league_id, l.name AS league_name,
             ${derivedCategory(seasonId)} AS category,
             (e.started_on <= ${today}::date AND (e.ended_on IS NULL OR e.ended_on >= ${today}::date)) AS active
      FROM enrollments e
      JOIN people p ON p.organization_id = e.organization_id AND p.id = e.person_id
      JOIN disciplines d ON d.organization_id = e.organization_id AND d.id = e.discipline_id
      JOIN leagues l ON l.organization_id = e.organization_id AND l.id = e.league_id
      WHERE e.organization_id = ${organizationId}::uuid
      ORDER BY d.name, l.name, 7 NULLS LAST`,
    tx.$queryRaw<{ enrollment_id: string; debt: bigint; overdue: bigint }[]>`
      WITH oc AS MATERIALIZED (${outstandingCharges(organizationId, Prisma.sql`AND c.enrollment_id IS NOT NULL`)})
      SELECT enrollment_id,
             COALESCE(SUM(outstanding) FILTER (WHERE outstanding > 0), 0)::bigint AS debt,
             COALESCE(SUM(outstanding) FILTER (WHERE outstanding > 0 AND due_date < ${today}::date), 0)::bigint AS overdue
      FROM oc GROUP BY enrollment_id`,
  ]);
  const owed = new Map(perEnrollment.map((r) => [r.enrollment_id, r]));
  const groups = new Map<string, DisciplineSummaryRow & { people: Set<string> }>();
  for (const e of enrollments) {
    const key = `${e.discipline_id}|${e.league_id}|${e.category ?? ''}`;
    const group = groups.get(key) ?? {
      disciplineId: e.discipline_id, disciplineName: e.discipline_name, leagueId: e.league_id, leagueName: e.league_name,
      category: e.category, enrolled: 0, debtors: 0, overdueCents: 0n, debtCents: 0n, people: new Set<string>(),
    };
    const debt = owed.get(e.id);
    if (e.active) group.enrolled += 1;
    if (debt && debt.overdue > 0n) group.people.add(e.person_id);
    group.overdueCents += debt?.overdue ?? 0n;
    group.debtCents += debt?.debt ?? 0n;
    groups.set(key, group);
  }
  const rows = [...groups.values()].map(({ people, ...row }) => ({ ...row, debtors: people.size }));

  const [social] = await tx.$queryRaw<{ debtors: number; overdue: bigint; debt: bigint }[]>`
    WITH oc AS MATERIALIZED (${outstandingCharges(organizationId, Prisma.sql`AND c.enrollment_id IS NULL`)})
    SELECT (count(DISTINCT person_id) FILTER (WHERE outstanding > 0 AND due_date < ${today}::date))::int AS debtors,
           COALESCE(SUM(outstanding) FILTER (WHERE outstanding > 0 AND due_date < ${today}::date), 0)::bigint AS overdue,
           COALESCE(SUM(outstanding) FILTER (WHERE outstanding > 0), 0)::bigint AS debt
    FROM oc`;

  const categories: DisciplineSummaryRow[] = rows;
  const byDiscipline = new Map<string, { disciplineId: string; disciplineName: string; enrolled: number; overdueCents: bigint; debtCents: bigint }>();
  for (const r of categories) {
    const total = byDiscipline.get(r.disciplineId)
      ?? { disciplineId: r.disciplineId, disciplineName: r.disciplineName, enrolled: 0, overdueCents: 0n, debtCents: 0n };
    total.enrolled += r.enrolled;
    total.overdueCents += r.overdueCents;
    total.debtCents += r.debtCents;
    byDiscipline.set(r.disciplineId, total);
  }
  return {
    seasonId,
    disciplines: [...byDiscipline.values()],
    categories,
    socialFee: { debtors: social?.debtors ?? 0, overdueCents: social?.overdue ?? 0n, debtCents: social?.debt ?? 0n },
  };
}
