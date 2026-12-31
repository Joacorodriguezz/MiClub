import { Prisma } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { todayInArgentina } from '../../shared/utils/dates';
import { currentSeason } from '../sports/sports.service';
import { decodeCursor, derivedCategory, encodeCursor } from './debtors.service';
import { accountHolders, arDate, chargeLedger, lastNotices, latestPromises, likeOf, plain, withHashJoins } from './ledger-sql';
import { accountTiras, buildLibretas } from './libreta.service';

/**
 * Deudores: una fila por socio, y una sola por cuenta cuando la comparten varios, con lo que debe en total y sus
 * integrantes. `people` cuenta socios: los que deben algo, con el mismo criterio que el padrón para lo que es de la
 * cuenta y no de una persona. Todo se deriva del ledger (regla 1). Una cuenta es deudora si tiene algún cargo vencido sin pagar
 * (con socio o por cuenta). Los filtros por disciplina, liga, categoría, año de nacimiento y "sin categoría"
 * dicen QUÉ cargos cuentan para decidir si la familia entra y para `matched*`; los totales `debtCents` y
 * `overdueCents` son siempre los de la familia entera, porque el mensaje de cobranza va por el total.
 *
 * Reglas escritas:
 *  - AVISADA: el último aviso es posterior (día en Argentina) al vencimiento más reciente de lo que debe.
 *    Si vence una cuota nueva después del aviso, la familia vuelve a estar sin avisar.
 *  - SIN AVISAR: tiene teléfono y no está avisada. SIN TELÉFONO: la cuenta no tiene teléfono cargado.
 *  - PROMESA VENCIDA: la última promesa no se cumplió y su fecha ya pasó.
 *
 * Sin N+1: una consulta agrega el ledger por cuenta; después, una consulta por cada dato de la página
 * (socios, inscripciones, deuda por socio, libretas), sin importar cuántas familias sean. Cursor por clave
 * (valor de orden + id de cuenta), así que la página 40 cuesta lo mismo que la primera y el orden es estable.
 */

export type FamilySort = 'debt' | 'months' | 'name' | 'oldest';
export type NoticeFilter = 'noticed' | 'unnoticed' | 'no-phone' | 'promise-overdue';

export interface FamilyFilter {
  disciplineId?: string;
  leagueId?: string;
  /** Nombre de la categoría deportiva (sin distinguir mayúsculas). */
  category?: string;
  /** Solo inscripciones sin categoría deportiva en la temporada. */
  uncategorized?: boolean;
  /** Sin ninguna disciplina vigente. */
  withoutDiscipline?: boolean;
  /** Tipo de socio. */
  categoryId?: string;
  memberStatus?: 'ACTIVE' | 'SUSPENDED' | 'INACTIVE';
  birthYear?: number;
  seasonId?: string;
  /** Meses con deuda vencida como mínimo y como máximo. Por defecto, mínimo 1. */
  minMonthsOwed?: number;
  maxMonthsOwed?: number;
  notice?: NoticeFilter;
  /** Busca por nombre de la familia, de un integrante, DNI. */
  search?: string;
  /** Por defecto `months`: primero quien debe más meses y, con los mismos meses, más plata. */
  sort?: FamilySort;
  cursor?: string;
  limit?: number;
  /** Año de la miniatura de meses. Por defecto, el de hoy. */
  year?: number;
}

export interface FamilyMember {
  personId: string;
  name: string;
  status: string;
  birthYear: number | null;
  debtCents: bigint;
  overdueCents: bigint;
  monthsOwed: number;
  /** Miniatura de 12 letras (enero a diciembre): P pagó, D debe, A pagó una parte, B beca, X anulado, N sin cobro, F sin emitir. */
  tira: string;
  uncategorized: boolean;
  enrollments: { id: string; disciplineName: string; leagueName: string; category: string | null; active: boolean }[];
}

export interface FamilyRow {
  accountId: string;
  name: string;
  /** Solo si quien consulta puede ver teléfonos. */
  phone: string | null;
  hasPhone: boolean;
  debtCents: bigint;
  overdueCents: bigint;
  matchedOverdueCents: bigint;
  monthsOwed: number;
  oldestDueDate: string | null;
  noticed: boolean;
  lastNotice: { at: Date; channel: string; userId: string } | null;
  promise: { id: string; promisedOn: string; amountCents: bigint; status: string } | null;
  /** Miniatura del renglón «De la cuenta» (lo que no es cuota de un integrante). Null si no hubo. */
  accountTira: string | null;
  members: FamilyMember[];
}

/** Cuentas, socios que deben y lo vencido de un grupo. */
export interface FamilyTotals { families: number; people: number; overdueCents: bigint }

/**
 * Totales por meses que debe, para las pestañas de la lista. Respetan todos los filtros menos el de meses. `months` 4
 * es «4 o más»; 0, quien solo debe cargos sin mes (una matrícula). La suma de los grupos es `all`.
 */
export interface FamilyTabs { all: FamilyTotals; byMonths: ({ months: number } & FamilyTotals)[] }

const MAX_LIMIT = 200;

export const listDebtorFamilies = (
  tx: TenantTransaction,
  organizationId: string,
  filter: FamilyFilter = {},
  options: { today?: string; includePhone?: boolean } = {},
) => withHashJoins(tx, () => familiesPage(tx, organizationId, filter, options.today ?? todayInArgentina(), options.includePhone ?? true));

interface PageRow {
  account_id: string; name: string; phone: string | null; has_phone: boolean; debt: bigint; overdue: bigint;
  m_overdue: bigint; months: number; oldest: string | null; noticed: boolean; notice_at: Date | null;
  notice_channel: string | null; notice_user: string | null; promise_id: string | null; promised_on: string | null;
  promise_amount: bigint | null; promise_status: string | null; sort_key: string; total: number; total_people: number; total_overdue: bigint;
}

async function familiesPage(
  tx: TenantTransaction,
  organizationId: string,
  filter: FamilyFilter,
  today: string,
  includePhone: boolean,
) {
  const limit = Math.min(Math.max(filter.limit ?? 50, 1), MAX_LIMIT);
  const sort: FamilySort = filter.sort ?? 'months';
  const seasonId = filter.seasonId ?? (await currentSeason(tx, organizationId, today))?.id ?? null;
  const year = filter.year ?? Number(today.slice(0, 4));
  const org = Prisma.sql`${organizationId}::uuid`;

  // Qué cargos cuentan para los filtros de alcance.
  const byEnrollment = Boolean(filter.leagueId || filter.category || filter.uncategorized);
  const scope: Prisma.Sql[] = [];
  if (filter.disciplineId) scope.push(Prisma.sql`oc.discipline_id = ${filter.disciplineId}::uuid`);
  if (byEnrollment) scope.push(Prisma.sql`oc.enrollment_id IN (SELECT id FROM enr)`);
  const who: Prisma.Sql[] = [];
  if (filter.birthYear) who.push(Prisma.sql`EXTRACT(YEAR FROM p.birth_date)::int = ${filter.birthYear}`);
  if (filter.categoryId) who.push(Prisma.sql`p.category_id = ${filter.categoryId}::uuid`);
  if (filter.memberStatus) who.push(Prisma.sql`p.status::text = ${filter.memberStatus}`);
  if (filter.withoutDiscipline) {
    who.push(Prisma.sql`NOT EXISTS (SELECT 1 FROM enrollments e WHERE e.organization_id = p.organization_id AND e.person_id = p.id
      AND e.started_on <= ${today}::date AND (e.ended_on IS NULL OR e.ended_on >= ${today}::date))`);
  }
  if (who.length > 0) scope.push(Prisma.sql`oc.owner_id IN (SELECT p.id FROM people p WHERE p.organization_id = ${org} AND ${Prisma.join(who, ' AND ')})`);
  const late = Prisma.sql`oc.outstanding > 0 AND oc.due_date < ${today}::date`;
  const inScope = scope.length > 0 ? Prisma.join(scope, ' AND ') : Prisma.sql`TRUE`;

  const enrWhere: Prisma.Sql[] = [Prisma.sql`e.organization_id = ${org}`];
  if (filter.disciplineId) enrWhere.push(Prisma.sql`e.discipline_id = ${filter.disciplineId}::uuid`);
  if (filter.leagueId) enrWhere.push(Prisma.sql`e.league_id = ${filter.leagueId}::uuid`);
  if (filter.category) enrWhere.push(Prisma.sql`lower(${derivedCategory(seasonId)}) = lower(${filter.category})`);
  if (filter.uncategorized) enrWhere.push(Prisma.sql`${derivedCategory(seasonId)} IS NULL`);
  const enrCte = byEnrollment
    ? Prisma.sql`enr AS MATERIALIZED (
        SELECT e.id FROM enrollments e JOIN people p ON p.organization_id = e.organization_id AND p.id = e.person_id
        WHERE ${Prisma.join(enrWhere, ' AND ')}),`
    : Prisma.empty;

  // Entra toda familia con algo vencido dentro del alcance. Un cargo suelto (matrícula, extraordinario) no tiene mes:
  // contar meses con un mínimo de 1 por defecto dejaba afuera a la familia que solo debe eso.
  const where: Prisma.Sql[] = [Prisma.sql`b.m_overdue > 0`];
  switch (filter.notice) {
    case 'noticed': where.push(Prisma.sql`b.noticed`); break;
    case 'unnoticed': where.push(Prisma.sql`b.has_phone AND NOT b.noticed`); break;
    case 'no-phone': where.push(Prisma.sql`NOT b.has_phone`); break;
    case 'promise-overdue': where.push(Prisma.sql`b.promise_status = 'OVERDUE'`); break;
    default: break;
  }
  for (const word of (filter.search ?? '').split(/\s+/).filter(Boolean).slice(0, 5)) {
    const like = likeOf(word);
    // «40.111.222» y «40111222» son el mismo DNI.
    const dni = likeOf(word.replace(/\./g, '') || word);
    where.push(Prisma.sql`(${plain(Prisma.sql`b.name`, like)} OR EXISTS (
      SELECT 1 FROM people p WHERE p.organization_id = ${org} AND p.account_id = b.account_id
        AND (${plain(Prisma.sql`p.first_name || ' ' || p.last_name`, like)} OR p.dni LIKE ${dni})))`);
  }

  const monthsWhere = [...where];
  if (filter.minMonthsOwed) monthsWhere.push(Prisma.sql`b.m_months >= ${filter.minMonthsOwed}`);
  if (filter.maxMonthsOwed !== undefined) monthsWhere.push(Prisma.sql`b.m_months <= ${filter.maxMonthsOwed}`);

  // Cada orden usa una sola dirección en todas sus columnas para que el cursor sea una comparación de filas.
  const order = {
    debt: { key: Prisma.sql`b.overdue`, cast: 'bigint', dir: 'DESC' },
    months: { key: Prisma.sql`ARRAY[b.months, b.overdue]::bigint[]`, cast: 'bigint[]', dir: 'DESC' },
    name: { key: Prisma.sql`regexp_replace(lower(b.name), '^familia\\s+', '')`, cast: 'text', dir: 'ASC' },
    oldest: { key: Prisma.sql`to_char(b.oldest, 'YYYY-MM-DD')`, cast: 'text', dir: 'ASC' },
  }[sort];
  const cursor = filter.cursor ? decodeCursor(filter.cursor) : null;
  const cursorWhere = cursor
    ? Prisma.sql`WHERE (r.sort_key::${Prisma.raw(order.cast)}, r.account_id) ${Prisma.raw(order.dir === 'DESC' ? '<' : '>')}
        (${cursor.v}::${Prisma.raw(order.cast)}, ${cursor.id}::uuid)`
    : Prisma.empty;

  const base = Prisma.sql`${enrCte}
    holder AS MATERIALIZED (${accountHolders(organizationId, today)}),
    oc AS MATERIALIZED (
      SELECT l.*, COALESCE(l.person_id, holder.person_id) AS owner_id
      FROM (${chargeLedger(organizationId)}) l LEFT JOIN holder ON holder.account_id = l.account_id),
    agg AS MATERIALIZED (
      SELECT oc.account_id,
             (SUM(oc.outstanding) FILTER (WHERE oc.outstanding > 0))::bigint AS debt,
             (SUM(oc.outstanding) FILTER (WHERE ${late}))::bigint AS overdue,
             (COUNT(DISTINCT oc.billing_period_id) FILTER (WHERE ${late} AND oc.type <> 'LATE_FEE'))::int AS months,
             MIN(oc.due_date) FILTER (WHERE ${late}) AS oldest, MAX(oc.due_date) FILTER (WHERE ${late}) AS latest_due,
             (SUM(oc.outstanding) FILTER (WHERE ${late} AND ${inScope}))::bigint AS m_overdue,
             (COUNT(DISTINCT oc.billing_period_id) FILTER (WHERE ${late} AND ${inScope} AND oc.type <> 'LATE_FEE'))::int AS m_months,
             -- Lo que no se sabe de quién es cuenta como uno: alguien debe.
             GREATEST(COUNT(DISTINCT oc.owner_id) FILTER (WHERE ${late} AND ${inScope}), 1)::int AS m_people
      FROM oc GROUP BY oc.account_id HAVING COUNT(*) FILTER (WHERE ${late}) > 0),
    b AS (
      SELECT a.id AS account_id, a.name, a.phone, agg.debt, agg.overdue, agg.months,
             agg.oldest, agg.m_overdue, agg.m_months, agg.m_people,
             (a.phone IS NOT NULL AND btrim(a.phone) <> '') AS has_phone,
             (ln.created_at IS NOT NULL AND ${arDate(Prisma.sql`ln.created_at`)} > agg.latest_due) AS noticed,
             ln.created_at AS notice_at, ln.channel::text AS notice_channel, ln.created_by_user_id AS notice_user,
             lp.promise_id, to_char(lp.promised_on, 'YYYY-MM-DD') AS promised_on, lp.amount_cents AS promise_amount,
             lp.status AS promise_status
      FROM agg
      JOIN accounts a ON a.organization_id = ${org} AND a.id = agg.account_id AND a.deleted_at IS NULL
      LEFT JOIN (${lastNotices(organizationId)}) ln ON ln.account_id = a.id
      LEFT JOIN (${latestPromises(organizationId, today)}) lp ON lp.account_id = a.id)`;

  const rows = await tx.$queryRaw<PageRow[]>`
    WITH ${base},
    r AS (
      SELECT b.*, to_char(b.oldest, 'YYYY-MM-DD') AS oldest_text, (${order.key})::text AS sort_key, (count(*) OVER ())::int AS total,
             (SUM(b.overdue) OVER ())::bigint AS total_overdue, (SUM(b.m_people) OVER ())::int AS total_people
      FROM b WHERE ${Prisma.join(monthsWhere, ' AND ')})
    SELECT r.account_id, r.name, r.phone, r.has_phone, r.debt, r.overdue, r.m_overdue, r.months, r.oldest_text AS oldest,
           r.noticed, r.notice_at, r.notice_channel, r.notice_user, r.promise_id, r.promised_on, r.promise_amount,
           r.promise_status, r.sort_key, r.total, r.total_overdue, r.total_people
    FROM r ${cursorWhere}
    ORDER BY r.sort_key::${Prisma.raw(order.cast)} ${Prisma.raw(order.dir)}, r.account_id ${Prisma.raw(order.dir)}
    LIMIT ${limit + 1}`;

  // Los totales no cambian de una página a la otra: van solo con la primera.
  const groups = cursor ? null : await tx.$queryRaw<{ months: number; families: number; people: number; overdue: bigint }[]>`
    WITH ${base}
    SELECT LEAST(b.m_months, 4)::int AS months, count(*)::int AS families, SUM(b.m_people)::int AS people, SUM(b.overdue)::bigint AS overdue
    FROM b WHERE ${Prisma.join(where, ' AND ')} GROUP BY 1 ORDER BY 1`;
  const tabs: FamilyTabs | null = groups && {
    all: { families: groups.reduce((n, g) => n + g.families, 0), people: groups.reduce((n, g) => n + g.people, 0), overdueCents: groups.reduce((n, g) => n + g.overdue, 0n) },
    byMonths: groups.map((g) => ({ months: g.months, families: g.families, people: g.people, overdueCents: g.overdue })),
  };

  const page = rows.slice(0, limit);
  const more = rows.length > limit;
  const last = page[page.length - 1];
  const accountIds = page.map((r) => r.account_id);

  const members = accountIds.length === 0 ? [] : await tx.person.findMany({
    where: { organizationId, accountId: { in: accountIds } },
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
    select: { id: true, accountId: true, firstName: true, lastName: true, status: true, birthDate: true },
  });
  const personIds = members.map((m) => m.id);
  const [enrollments, perPerson, libretas, tiras] = accountIds.length === 0 ? [[], [], [], new Map<string, string>()] : await Promise.all([
    tx.$queryRaw<{ person_id: string; id: string; discipline_name: string; league_name: string; category: string | null; active: boolean }[]>`
      SELECT e.person_id, e.id, d.name AS discipline_name, l.name AS league_name, ${derivedCategory(seasonId)} AS category,
             (e.started_on <= ${today}::date AND (e.ended_on IS NULL OR e.ended_on >= ${today}::date)) AS active
      FROM enrollments e
      JOIN people p ON p.organization_id = e.organization_id AND p.id = e.person_id
      JOIN disciplines d ON d.organization_id = e.organization_id AND d.id = e.discipline_id
      JOIN leagues l ON l.organization_id = e.organization_id AND l.id = e.league_id
      WHERE e.organization_id = ${org} AND e.person_id = ANY(${personIds}::uuid[])
      ORDER BY d.name, e.started_on, e.id`,
    tx.$queryRaw<{ person_id: string | null; debt: bigint; overdue: bigint; months: number }[]>`
      WITH l AS (${chargeLedger(organizationId, Prisma.sql`AND c.account_id = ANY(${accountIds}::uuid[])`, accountIds)})
      SELECT person_id, (SUM(outstanding) FILTER (WHERE outstanding > 0))::bigint AS debt,
             COALESCE(SUM(outstanding) FILTER (WHERE outstanding > 0 AND due_date < ${today}::date), 0)::bigint AS overdue,
             (COUNT(DISTINCT billing_period_id) FILTER (WHERE outstanding > 0 AND due_date < ${today}::date AND type <> 'LATE_FEE'))::int AS months
      FROM l GROUP BY person_id`,
    buildLibretas(tx, organizationId, members.map((m) => ({ id: m.id, firstName: m.firstName, lastName: m.lastName, status: m.status })), year, today),
    accountTiras(tx, organizationId, accountIds, year, today),
  ]);
  const debtOf = new Map(perPerson.map((p) => [p.person_id, p]));
  const tiraOf = new Map(libretas.map((l) => [l.personId, l.tira]));
  const enrollmentsOf = new Map<string, FamilyMember['enrollments']>();
  for (const e of enrollments) {
    enrollmentsOf.set(e.person_id, [
      ...(enrollmentsOf.get(e.person_id) ?? []),
      { id: e.id, disciplineName: e.discipline_name, leagueName: e.league_name, category: e.category, active: e.active },
    ]);
  }
  const membersOf = new Map<string, FamilyMember[]>();
  for (const m of members) {
    const own = debtOf.get(m.id);
    const mine = enrollmentsOf.get(m.id) ?? [];
    membersOf.set(m.accountId, [
      ...(membersOf.get(m.accountId) ?? []),
      {
        personId: m.id, name: `${m.lastName}, ${m.firstName}`, status: m.status,
        birthYear: m.birthDate ? m.birthDate.getUTCFullYear() : null,
        debtCents: own?.debt ?? 0n, overdueCents: own?.overdue ?? 0n, monthsOwed: own?.months ?? 0,
        tira: tiraOf.get(m.id) ?? 'NNNNNNNNNNNN',
        uncategorized: mine.some((e) => e.active && e.category === null),
        enrollments: mine,
      },
    ]);
  }

  return {
    /** Filas de la lista. */
    total: rows[0]?.total ?? 0,
    /** Socios que deben, en todas esas filas. */
    totalPeople: rows[0]?.total_people ?? 0,
    /** Lo vencido de TODAS las cuentas que coinciden, no solo de esta página. */
    totalOverdueCents: rows[0]?.total_overdue ?? 0n,
    /** Null en las páginas siguientes. */
    tabs,
    seasonId,
    year,
    families: page.map((r): FamilyRow => ({
      accountId: r.account_id, name: r.name, phone: includePhone ? r.phone : null, hasPhone: r.has_phone,
      debtCents: r.debt, overdueCents: r.overdue, matchedOverdueCents: r.m_overdue, monthsOwed: r.months,
      oldestDueDate: r.oldest, noticed: r.noticed,
      lastNotice: r.notice_at && r.notice_channel && r.notice_user
        ? { at: r.notice_at, channel: r.notice_channel, userId: r.notice_user } : null,
      promise: r.promise_id && r.promised_on && r.promise_amount !== null && r.promise_status
        ? { id: r.promise_id, promisedOn: r.promised_on, amountCents: r.promise_amount, status: r.promise_status } : null,
      accountTira: tiras.get(r.account_id) ?? null,
      members: membersOf.get(r.account_id) ?? [],
    })),
    nextCursor: more && last ? encodeCursor({ v: last.sort_key, id: last.account_id }) : null,
  };
}
