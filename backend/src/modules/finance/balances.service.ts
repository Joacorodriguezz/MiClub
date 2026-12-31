import { Prisma } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { ORGANIZATION_TIME_ZONE, todayInArgentina } from '../../shared/utils/dates';

export interface AccountBalance {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  debtCents: bigint;
  overdueCents: bigint;
  creditCents: bigint;
  oldestDueDate: string | null;
  peopleCount: number;
  /** Nombres de pila, para distinguir a dos familias con el mismo apellido. */
  peopleNames: string;
  /** Socios que no están de baja, con su DNI: distingue a dos personas con el mismo nombre. Null si falta. */
  people: { firstName: string; dni: string | null }[];
}

/**
 * Lo que falta de cada cargo, derivado del ledger (regla 1): importe − ajustes −
 * aplicaciones de pagos no revertidos. Es la misma cuenta que `app_charge_outstanding`.
 */
const outstandingCharges = (organizationId: string) => Prisma.sql`
  SELECT c.id, c.account_id, c.billing_period_id, c.due_date,
         c.amount_cents - COALESCE(d.total, 0) AS net_cents,
         COALESCE(a.total, 0) AS paid_cents,
         c.amount_cents - COALESCE(d.total, 0) - COALESCE(a.total, 0) AS outstanding_cents
  FROM charges c
  LEFT JOIN (SELECT charge_id, SUM(amount_cents) AS total FROM charge_adjustments
             WHERE organization_id = ${organizationId}::uuid GROUP BY charge_id) d ON d.charge_id = c.id
  LEFT JOIN (SELECT pa.charge_id, SUM(pa.amount_cents) AS total FROM payment_allocations pa
             WHERE pa.organization_id = ${organizationId}::uuid
               AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.payment_id = pa.payment_id)
             GROUP BY pa.charge_id) a ON a.charge_id = c.id
  WHERE c.organization_id = ${organizationId}::uuid`;

const effectivePayments = (organizationId: string) => Prisma.sql`
  SELECT p.id, p.account_id, p.amount_cents, p.paid_at,
         GREATEST(p.amount_cents - COALESCE(a.total, 0) - COALESCE(rf.total, 0), 0) AS available_cents
  FROM payments p
  LEFT JOIN (SELECT payment_id, SUM(amount_cents) AS total FROM payment_refunds
             WHERE organization_id = ${organizationId}::uuid GROUP BY payment_id) rf ON rf.payment_id = p.id
  LEFT JOIN (SELECT payment_id, SUM(amount_cents) AS total FROM payment_allocations
             WHERE organization_id = ${organizationId}::uuid GROUP BY payment_id) a ON a.payment_id = p.id
  WHERE p.organization_id = ${organizationId}::uuid
    AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.payment_id = p.id)`;

export interface BalanceFilter {
  search?: string;
  status?: 'IN_ARREARS' | 'UP_TO_DATE' | 'WITH_DEBT';
  categoryId?: string;
  accountIds?: string[];
  limit?: number;
  offset?: number;
}

/** De estas cuentas, las que tienen el mismo nombre que otra del club (sin distinguir mayúsculas ni acentos). */
export async function accountsSharingName(tx: TenantTransaction, organizationId: string, accountIds: string[]): Promise<Set<string>> {
  if (accountIds.length === 0) return new Set();
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM (
      SELECT id, count(*) OVER (PARTITION BY translate(lower(trim(name)), 'áéíóúüñ', 'aeiouun')) AS same
      FROM accounts WHERE organization_id = ${organizationId}::uuid AND deleted_at IS NULL
    ) named WHERE same > 1 AND id = ANY(${accountIds}::uuid[])`;
  return new Set(rows.map((r) => r.id));
}

/** Saldos de las cuentas del club, con filtros y paginado. */
export async function listBalances(
  tx: TenantTransaction,
  organizationId: string,
  filter: BalanceFilter = {},
  today: string = todayInArgentina(),
): Promise<{ total: number; accounts: AccountBalance[] }> {
  const where: Prisma.Sql[] = [Prisma.sql`acc.organization_id = ${organizationId}::uuid AND acc.deleted_at IS NULL`];
  for (const word of (filter.search ?? '').split(/\s+/).filter(Boolean).slice(0, 5)) {
    const like = `%${word.replace(/[\\%_]/g, '\\$&')}%`;
    // Cada palabra tiene que aparecer en la cuenta o en alguno de sus socios. Sin acentos.
    const plain = (column: Prisma.Sql) =>
      Prisma.sql`translate(lower(${column}), 'áéíóúüñ', 'aeiouun') LIKE translate(lower(${like}), 'áéíóúüñ', 'aeiouun')`;
    where.push(Prisma.sql`(${plain(Prisma.sql`acc.name`)} OR EXISTS (
      SELECT 1 FROM people p WHERE p.organization_id = acc.organization_id AND p.account_id = acc.id
        AND (${plain(Prisma.sql`p.first_name || ' ' || p.last_name`)} OR p.dni LIKE ${like})))`);
  }
  if (filter.categoryId) {
    where.push(Prisma.sql`EXISTS (SELECT 1 FROM people p WHERE p.organization_id = acc.organization_id
      AND p.account_id = acc.id AND p.category_id = ${filter.categoryId}::uuid AND p.status <> 'INACTIVE')`);
  }
  if (filter.accountIds) where.push(Prisma.sql`acc.id = ANY(${filter.accountIds}::uuid[])`);
  if (filter.status === 'IN_ARREARS') where.push(Prisma.sql`COALESCE(ch.overdue, 0) > 0`);
  if (filter.status === 'UP_TO_DATE') where.push(Prisma.sql`COALESCE(ch.overdue, 0) = 0`);
  if (filter.status === 'WITH_DEBT') where.push(Prisma.sql`COALESCE(ch.debt, 0) > 0`);
  const orderBy =
    filter.status === 'IN_ARREARS' || filter.status === 'WITH_DEBT'
      ? Prisma.sql`COALESCE(ch.overdue, 0) DESC, COALESCE(ch.debt, 0) DESC, acc.name, acc.id`
      : Prisma.sql`acc.name, acc.id`;

  const rows = await tx.$queryRaw<
    {
      id: string; name: string; phone: string | null; email: string | null; debt: bigint; overdue: bigint;
      credit: bigint; oldest: string | null; people: number; people_names: string | null;
      members: { firstName: string; dni: string | null }[] | null; total: number;
    }[]
  >`
    WITH oc AS (${outstandingCharges(organizationId)}), ep AS (${effectivePayments(organizationId)})
    SELECT acc.id, acc.name, acc.phone, acc.email,
           COALESCE(ch.debt, 0)::bigint AS debt, COALESCE(ch.overdue, 0)::bigint AS overdue,
           COALESCE(pay.credit, 0)::bigint AS credit, to_char(ch.oldest, 'YYYY-MM-DD') AS oldest,
           (SELECT count(*) FROM people p WHERE p.organization_id = acc.organization_id
              AND p.account_id = acc.id AND p.status <> 'INACTIVE')::int AS people,
           (SELECT string_agg(p.first_name, ', ' ORDER BY p.birth_date NULLS LAST, p.first_name) FROM people p
            WHERE p.organization_id = acc.organization_id AND p.account_id = acc.id AND p.status <> 'INACTIVE') AS people_names,
           (SELECT json_agg(json_build_object('firstName', p.first_name, 'dni', p.dni) ORDER BY p.birth_date NULLS LAST, p.first_name) FROM people p
            WHERE p.organization_id = acc.organization_id AND p.account_id = acc.id AND p.status <> 'INACTIVE') AS members,
           (count(*) OVER ())::int AS total
    FROM accounts acc
    LEFT JOIN (SELECT account_id, SUM(outstanding_cents) AS debt,
                      SUM(outstanding_cents) FILTER (WHERE due_date < ${today}::date) AS overdue,
                      MIN(due_date) FILTER (WHERE outstanding_cents > 0) AS oldest
               FROM oc GROUP BY account_id) ch ON ch.account_id = acc.id
    LEFT JOIN (SELECT account_id, SUM(available_cents) AS credit FROM ep GROUP BY account_id) pay ON pay.account_id = acc.id
    WHERE ${Prisma.join(where, ' AND ')}
    ORDER BY ${orderBy}
    LIMIT ${filter.limit ?? 10_000} OFFSET ${filter.offset ?? 0}`;

  return {
    total: rows[0]?.total ?? 0,
    accounts: rows.map((r) => ({
      id: r.id,
      name: r.name,
      phone: r.phone,
      email: r.email,
      debtCents: r.debt,
      overdueCents: r.overdue,
      creditCents: r.credit,
      oldestDueDate: r.oldest,
      peopleCount: r.people,
      peopleNames: r.people_names ?? '',
      people: r.members ?? [],
    })),
  };
}

export interface Dashboard {
  period: { id: string; year: number; month: number; billedCents: bigint; collectedCents: bigint } | null;
  receivedThisMonthCents: bigint;
  debtCents: bigint;
  overdueCents: bigint;
  accountsInArrears: number;
  accountsCount: number;
  activePeople: number;
}

/** Los números del panel. `period` es el último período emitido. */
export async function getDashboard(
  tx: TenantTransaction,
  organizationId: string,
  today: string = todayInArgentina(),
): Promise<Dashboard> {
  const [row] = await tx.$queryRaw<
    {
      period_id: string | null; year: number | null; month: number | null; billed: bigint; collected: bigint;
      received: bigint; debt: bigint; overdue: bigint; in_arrears: number; accounts: number; people: number;
    }[]
  >`
    WITH oc AS (${outstandingCharges(organizationId)}), ep AS (${effectivePayments(organizationId)}),
    last_period AS (SELECT id, year, month FROM billing_periods
      WHERE organization_id = ${organizationId}::uuid AND status <> 'OPEN' ORDER BY year DESC, month DESC LIMIT 1)
    SELECT (SELECT id FROM last_period) AS period_id, (SELECT year FROM last_period) AS year,
           (SELECT month FROM last_period) AS month,
           COALESCE((SELECT SUM(net_cents) FROM oc WHERE billing_period_id = (SELECT id FROM last_period)), 0)::bigint AS billed,
           COALESCE((SELECT SUM(paid_cents) FROM oc WHERE billing_period_id = (SELECT id FROM last_period)), 0)::bigint AS collected,
           COALESCE((SELECT SUM(amount_cents) FROM ep
             WHERE date_trunc('month', paid_at AT TIME ZONE ${ORGANIZATION_TIME_ZONE}) = date_trunc('month', ${today}::date::timestamp)), 0)::bigint AS received,
           COALESCE((SELECT SUM(outstanding_cents) FROM oc), 0)::bigint AS debt,
           COALESCE((SELECT SUM(outstanding_cents) FROM oc WHERE due_date < ${today}::date), 0)::bigint AS overdue,
           (SELECT count(DISTINCT account_id) FROM oc WHERE due_date < ${today}::date AND outstanding_cents > 0)::int AS in_arrears,
           (SELECT count(*) FROM accounts WHERE organization_id = ${organizationId}::uuid AND deleted_at IS NULL)::int AS accounts,
           (SELECT count(*) FROM people WHERE organization_id = ${organizationId}::uuid AND status = 'ACTIVE')::int AS people`;
  if (!row) throw new Error('El panel no devolvió filas');
  return {
    period:
      row.period_id && row.year !== null && row.month !== null
        ? { id: row.period_id, year: row.year, month: row.month, billedCents: row.billed, collectedCents: row.collected }
        : null,
    receivedThisMonthCents: row.received,
    debtCents: row.debt,
    overdueCents: row.overdue,
    accountsInArrears: row.in_arrears,
    accountsCount: row.accounts,
    activePeople: row.people,
  };
}

/**
 * Cuentas con algo para hacer en el reparto, entre las pedidas: dinero sin aplicar que no esté reservado, o un adelanto
 * cuya cuota ya se emitió.
 */
export async function accountsWithCredit(
  tx: TenantTransaction,
  organizationId: string,
  accountIds: string[],
): Promise<string[]> {
  const rows = await tx.$queryRaw<{ account_id: string }[]>`
    WITH ep AS (${effectivePayments(organizationId)}),
    held AS (
      SELECT v.payment_id, SUM(v.amount_cents - COALESCE(s.applied_cents, 0)) AS total
      FROM payment_advances v
      LEFT JOIN payment_advance_settlements s ON s.advance_id = v.id
      WHERE v.organization_id = ${organizationId}::uuid
        AND NOT EXISTS (SELECT 1 FROM payment_advance_releases x WHERE x.advance_id = v.id)
      GROUP BY v.payment_id)
    SELECT ep.account_id FROM ep LEFT JOIN held ON held.payment_id = ep.id
    WHERE ep.account_id = ANY(${accountIds}::uuid[])
    GROUP BY ep.account_id HAVING SUM(ep.available_cents - COALESCE(held.total, 0)) > 0
    UNION
    SELECT v.account_id
    FROM payment_advances v
    JOIN billing_periods bp ON bp.organization_id = v.organization_id AND bp.year = v.year AND bp.month = v.month
    JOIN charges c ON c.organization_id = v.organization_id AND c.billing_period_id = bp.id AND c.account_id = v.account_id
      AND c.type = 'FEE' AND c.person_id IS NOT DISTINCT FROM v.person_id AND c.discipline_id IS NOT DISTINCT FROM v.discipline_id
    WHERE v.organization_id = ${organizationId}::uuid AND v.account_id = ANY(${accountIds}::uuid[])
      AND NOT EXISTS (SELECT 1 FROM payment_advance_settlements s WHERE s.advance_id = v.id)
      AND NOT EXISTS (SELECT 1 FROM payment_advance_releases x WHERE x.advance_id = v.id)
    ORDER BY account_id`;
  return rows.map((row) => row.account_id);
}
