import { Prisma } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { formatDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { derivedCategory } from '../finance/debtors.service';
import { chargeLedger, likeOf, plain, withHashJoins } from '../finance/ledger-sql';
import { currentSeason } from '../sports/sports.service';

/**
 * Padrón por persona: qué hace cada socio en el club y cómo está con la cuota. La deuda es SUYA (regla 1, derivada del
 * ledger): lo que debe otra persona de su cuenta no se le suma, así la lista entera da lo mismo que las cuentas.
 */

export interface DirectoryFilter {
  search?: string;
  status?: 'IN_ARREARS' | 'UP_TO_DATE' | 'WITH_DEBT';
  /** Sin valor, los que no están de baja. */
  memberStatus?: 'ACTIVE' | 'SUSPENDED' | 'INACTIVE';
  /** Tipo de socio. */
  categoryId?: string;
  disciplineId?: string;
  /** Sin ninguna disciplina vigente. */
  withoutDiscipline?: boolean;
  leagueId?: string;
  /** Categoría deportiva. El mismo nombre puede ser otro año según la liga. */
  category?: string;
  /** En una disciplina, pero sin categoría esta temporada. */
  uncategorized?: boolean;
  personId?: string;
  limit?: number;
  offset?: number;
}

export interface Sport { disciplineName: string; leagueName: string; category: string | null }

export interface DirectoryRow {
  id: string;
  accountId: string;
  firstName: string;
  lastName: string;
  dni: string | null;
  status: string;
  birthDate: string | null;
  joinedOn: string;
  categoryName: string;
  phone: string | null;
  email: string | null;
  sports: Sport[];
  debtCents: bigint;
  overdueCents: bigint;
  /** Meses con cuota vencida impaga. Los recargos no cuentan. */
  monthsOwed: number;
  oldestDueDate: string | null;
  /** De `debtCents`, lo que se le cobró a la cuenta y no a una persona, y se le atribuye. */
  accountLevelCents: bigint;
  /** Lo que debe la cuenta entera. Con una sola persona es lo mismo que `debtCents`. */
  accountDebtCents: bigint;
  /** De eso, lo que no se sabe de quién es: no se le carga a nadie. */
  unassignedDebtCents: bigint;
}

const active = (today: string) => Prisma.sql`(e.ended_on IS NULL OR e.ended_on >= ${today}::date)`;

function sportsWhere(filter: DirectoryFilter, seasonId: string | null, today: string): Prisma.Sql | null {
  const mine = Prisma.sql`SELECT 1 FROM enrollments e WHERE e.organization_id = p.organization_id AND e.person_id = p.id AND ${active(today)}`;
  if (filter.withoutDiscipline) return Prisma.sql`NOT EXISTS (${mine})`;
  const parts: Prisma.Sql[] = [];
  if (filter.disciplineId) parts.push(Prisma.sql`AND e.discipline_id = ${filter.disciplineId}::uuid`);
  if (filter.leagueId) parts.push(Prisma.sql`AND e.league_id = ${filter.leagueId}::uuid`);
  if (filter.uncategorized) parts.push(Prisma.sql`AND ${derivedCategory(seasonId)} IS NULL`);
  else if (filter.category) parts.push(Prisma.sql`AND lower(${derivedCategory(seasonId)}) = lower(${filter.category})`);
  return parts.length === 0 ? null : Prisma.sql`EXISTS (${mine} ${Prisma.join(parts, ' ')})`;
}

export const listDirectory = (tx: TenantTransaction, organizationId: string, filter: DirectoryFilter = {}, today: string = todayInArgentina()) =>
  withHashJoins(tx, () => directoryPage(tx, organizationId, filter, today));

async function directoryPage(
  tx: TenantTransaction, organizationId: string, filter: DirectoryFilter, today: string,
): Promise<{ total: number; people: DirectoryRow[] }> {
  const seasonId = (await currentSeason(tx, organizationId, today))?.id ?? null;
  const where: Prisma.Sql[] = [Prisma.sql`p.organization_id = ${organizationId}::uuid`];
  if (filter.personId) where.push(Prisma.sql`p.id = ${filter.personId}::uuid`);
  else if (filter.memberStatus) where.push(Prisma.sql`p.status::text = ${filter.memberStatus}`);
  else where.push(Prisma.sql`p.status <> 'INACTIVE'`);
  for (const word of (filter.search ?? '').split(/\s+/).filter(Boolean).slice(0, 5)) {
    const digits = word.replace(/\./g, '');
    where.push(Prisma.sql`(${plain(Prisma.sql`p.first_name || ' ' || p.last_name`, likeOf(word))} OR p.dni LIKE ${likeOf(digits || word)})`);
  }
  if (filter.categoryId) where.push(Prisma.sql`p.category_id = ${filter.categoryId}::uuid`);
  const sports = sportsWhere(filter, seasonId, today);
  if (sports) where.push(sports);
  if (filter.status === 'IN_ARREARS') where.push(Prisma.sql`COALESCE(o.overdue, 0) > 0`);
  if (filter.status === 'UP_TO_DATE') where.push(Prisma.sql`COALESCE(o.overdue, 0) = 0`);
  if (filter.status === 'WITH_DEBT') where.push(Prisma.sql`COALESCE(o.debt, 0) > 0`);
  const adultBefore = `${Number(today.slice(0, 4)) - 18}${today.slice(4)}`;

  const rows = await tx.$queryRaw<{
    id: string; account_id: string; first_name: string; last_name: string; dni: string | null; status: string;
    birth_date: Date | null; joined_on: Date; category_name: string; phone: string | null; email: string | null;
    debt: bigint; overdue: bigint; months: number; oldest: string | null; account_level: bigint; account_debt: bigint; unassigned: bigint; total: number;
  }[]>`
    WITH ld AS MATERIALIZED (SELECT * FROM (${chargeLedger(organizationId)}) l WHERE l.outstanding > 0),
    -- A quién se le atribuye lo que es de la cuenta y no de una persona: si es la única, a ella; si no, el mismo
    -- criterio del carnet (accountHolder): el titular adulto o el adulto de más edad, nunca un menor.
    holder AS MATERIALIZED (
      SELECT DISTINCT ON (m.account_id) m.account_id, m.id AS person_id
      FROM (SELECT q.id, q.account_id, q.status, q.birth_date,
                   count(*) OVER (PARTITION BY q.account_id) AS everyone,
                   count(*) FILTER (WHERE q.status <> 'INACTIVE') OVER (PARTITION BY q.account_id) AS current,
                   EXISTS (SELECT 1 FROM person_user_links k WHERE k.organization_id = q.organization_id AND k.person_id = q.id
                             AND k.relation = 'TITULAR' AND k.revoked_at IS NULL) AS titular
            FROM people q WHERE q.organization_id = ${organizationId}::uuid) m
      WHERE m.everyone = 1 OR (m.status <> 'INACTIVE' AND (m.current = 1 OR m.birth_date <= ${adultBefore}::date))
      ORDER BY m.account_id, m.titular DESC, m.birth_date, m.id),
    mine AS MATERIALIZED (
      SELECT ld.*, COALESCE(ld.person_id, h.person_id) AS owner_id
      FROM ld LEFT JOIN holder h ON h.account_id = ld.account_id),
    owed AS (
      SELECT owner_id, SUM(outstanding) AS debt, SUM(outstanding) FILTER (WHERE due_date < ${today}::date) AS overdue,
             COUNT(DISTINCT billing_period_id) FILTER (WHERE due_date < ${today}::date AND type <> 'LATE_FEE') AS months,
             MIN(due_date) FILTER (WHERE due_date < ${today}::date) AS oldest,
             SUM(outstanding) FILTER (WHERE person_id IS NULL) AS account_level
      FROM mine WHERE owner_id IS NOT NULL GROUP BY owner_id),
    shared AS (
      SELECT account_id, SUM(outstanding) AS debt, SUM(outstanding) FILTER (WHERE owner_id IS NULL) AS unassigned
      FROM mine GROUP BY account_id)
    SELECT p.id, p.account_id, p.first_name, p.last_name, p.dni, p.status::text AS status, p.birth_date, p.joined_on,
           cat.name AS category_name, acc.phone, acc.email,
           COALESCE(o.debt, 0)::bigint AS debt, COALESCE(o.overdue, 0)::bigint AS overdue, COALESCE(o.months, 0)::int AS months,
           to_char(o.oldest, 'YYYY-MM-DD') AS oldest,
           COALESCE(o.account_level, 0)::bigint AS account_level, COALESCE(s.debt, 0)::bigint AS account_debt, COALESCE(s.unassigned, 0)::bigint AS unassigned,
           (count(*) OVER ())::int AS total
    FROM people p
    JOIN accounts acc ON acc.organization_id = p.organization_id AND acc.id = p.account_id
    JOIN categories cat ON cat.organization_id = p.organization_id AND cat.id = p.category_id
    LEFT JOIN owed o ON o.owner_id = p.id
    LEFT JOIN shared s ON s.account_id = p.account_id
    WHERE ${Prisma.join(where, ' AND ')}
    ORDER BY translate(lower(p.last_name || ' ' || p.first_name), 'áéíóúüñ', 'aeiouun'), p.id
    LIMIT ${filter.limit ?? 10_000} OFFSET ${filter.offset ?? 0}`;

  const byPerson = await sportsOf(tx, organizationId, rows.map((r) => r.id), seasonId, today);
  return {
    total: rows[0]?.total ?? 0,
    people: rows.map((r) => ({
      id: r.id, accountId: r.account_id, firstName: r.first_name, lastName: r.last_name, dni: r.dni, status: r.status,
      birthDate: r.birth_date && formatDateOnly(r.birth_date), joinedOn: formatDateOnly(r.joined_on),
      categoryName: r.category_name, phone: r.phone, email: r.email, sports: byPerson.get(r.id) ?? [],
      debtCents: r.debt, overdueCents: r.overdue, monthsOwed: r.months, oldestDueDate: r.oldest,
      accountLevelCents: r.account_level, accountDebtCents: r.account_debt, unassignedDebtCents: r.unassigned,
    })),
  };
}

/** Disciplinas vigentes de estas personas, con la categoría de la temporada. Una sola consulta. */
async function sportsOf(
  tx: TenantTransaction, organizationId: string, ids: string[], seasonId: string | null, today: string,
): Promise<Map<string, Sport[]>> {
  const result = new Map<string, Sport[]>();
  if (ids.length === 0) return result;
  const rows = await tx.$queryRaw<{ person_id: string; discipline: string; league: string; category: string | null }[]>`
    SELECT e.person_id, d.name AS discipline, l.name AS league, ${derivedCategory(seasonId)} AS category
    FROM enrollments e
    JOIN people p ON p.organization_id = e.organization_id AND p.id = e.person_id
    JOIN disciplines d ON d.organization_id = e.organization_id AND d.id = e.discipline_id
    JOIN leagues l ON l.organization_id = e.organization_id AND l.id = e.league_id
    WHERE e.organization_id = ${organizationId}::uuid AND e.person_id = ANY(${ids}::uuid[]) AND ${active(today)}
    ORDER BY d.name, e.started_on`;
  for (const r of rows) {
    result.set(r.person_id, [...(result.get(r.person_id) ?? []), { disciplineName: r.discipline, leagueName: r.league, category: r.category }]);
  }
  return result;
}

/** Disciplinas y categorías en las que hay alguien hoy, para los filtros. */
export async function listSportsInUse(tx: TenantTransaction, organizationId: string, today: string = todayInArgentina()) {
  const seasonId = (await currentSeason(tx, organizationId, today))?.id ?? null;
  const sports = await tx.$queryRaw<{ disciplineId: string; disciplineName: string; leagueId: string; leagueName: string; category: string | null }[]>`
    SELECT DISTINCT d.id AS "disciplineId", d.name AS "disciplineName", l.id AS "leagueId", l.name AS "leagueName", ${derivedCategory(seasonId)} AS category
    FROM enrollments e
    JOIN people p ON p.organization_id = e.organization_id AND p.id = e.person_id AND p.status <> 'INACTIVE'
    JOIN disciplines d ON d.organization_id = e.organization_id AND d.id = e.discipline_id
    JOIN leagues l ON l.organization_id = e.organization_id AND l.id = e.league_id
    WHERE e.organization_id = ${organizationId}::uuid AND ${active(today)}
    ORDER BY 2, 4, 5`;
  return { sports };
}
