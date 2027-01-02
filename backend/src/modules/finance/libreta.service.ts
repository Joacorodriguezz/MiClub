import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { notFound } from '../../shared/errors/http-error';
import { formatDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { type AdvanceView, listAdvances } from './advances';
import { arDate, withHashJoins } from './ledger-sql';
import { type CellCharge, type LibretaCell, resolveCell, worstPerMonth } from './libreta-cell';

/**
 * Libreta anual: por persona, una fila por cuota (la social y una por disciplina) y doce casilleros. La de la
 * familia suma un renglón «De la cuenta» (cuotas por cuenta y cargos sueltos) y el saldo de otros años, así su
 * total es el de la cuenta corriente. Todo se
 * deriva del ledger en cada consulta (regla 1). Sirve igual al club (`withTenant`) y al socio (`withMember`):
 * lo único que cambia es el rol de la transacción, y con él lo que la base deja ver. Por eso las consultas piden
 * solo columnas que el socio puede leer y nunca traen notas internas ni usuarios del club.
 *
 * Sin N+1: son cuatro consultas por pedido, sin importar cuántas personas ni cuántos meses.
 */

/** Año de la libreta en la query. Por defecto, el de hoy. */
export const yearQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() });

export interface LibretaLine {
  /** Null en la cuota social. */
  disciplineId: string | null;
  name: string;
  /** `lateFee`: el recargo por mora de la cuota del casillero. El resto del casillero describe solo la cuota. */
  months: (LibretaCell & { lateFee: LibretaCell | null })[];
  /** Incluyen los recargos; `lateFeeDebtCents` dice cuánto de la deuda son recargos. */
  totals: { paidCents: bigint; debtCents: bigint; overdueCents: bigint; lateFeeDebtCents: bigint };
}

export interface PersonLibreta {
  personId: string;
  name: string;
  status: string;
  lines: LibretaLine[];
  /** El peor estado de cada mes entre todas sus cuotas (la miniatura de la lista). */
  tira: string;
}

export interface Owed {
  debtCents: bigint;
  overdueCents: bigint;
}

export interface Libreta {
  year: number;
  today: string;
  accountId: string | null;
  /** `totals`: todo lo que debe cada persona en la cuenta, de cualquier año. */
  people: (PersonLibreta & { totals: Owed })[];
  /**
   * Lo del año que no es cuota de un integrante: cuotas por cuenta, cargos sueltos y cargos de quien ya no está en
   * la cuenta. Null si no hay ninguno y en la libreta de un socio.
   */
  accountLine: LibretaLine | null;
  /** Lo que se debe de cargos que no entran en este año (o, en la de un socio, de sus cargos fuera de la grilla). `lateFeeDebtCents`: cuánto son recargos. */
  otherYears: Owed & { lateFeeDebtCents: bigint };
  /** Renglones + «De la cuenta» + otros años. En la libreta de la familia es la deuda de la cuenta corriente. */
  totals: Owed;
  /** Cuotas del año adelantadas, para marcarlas en la grilla. */
  advances: AdvanceView[];
}

interface CellRow {
  account_id: string;
  person_id: string | null;
  discipline_id: string | null;
  /** Cuota emitida en un período, o su recargo (no un cargo suelto). */
  is_fee: boolean;
  is_late: boolean;
  /** Del período; en un cargo suelto, los de su vencimiento. */
  year: number;
  month: number;
  due_date: Date;
  amount_cents: bigint;
  adjusted: bigint;
  has_void: boolean;
  has_scholarship: boolean;
  paid: bigint;
  paid_on: string | null;
}

/**
 * Cargos con ajustes y pagos agregados una sola vez. `where` filtra sobre `charges c` y `billing_periods bp`
 * (que falta en los cargos sueltos).
 */
async function loadCharges(tx: TenantTransaction, organizationId: string, where: Prisma.Sql) {
  return tx.$queryRaw<CellRow[]>`
    WITH chs AS MATERIALIZED (
      SELECT c.id, c.account_id, c.person_id, c.discipline_id, c.due_date, c.amount_cents,
             (c.type IN ('FEE', 'LATE_FEE') AND bp.id IS NOT NULL) AS is_fee,
             (c.type = 'LATE_FEE') AS is_late,
             COALESCE(bp.year, EXTRACT(YEAR FROM c.due_date)::int) AS year,
             COALESCE(bp.month, EXTRACT(MONTH FROM c.due_date)::int) AS month
      FROM charges c
      LEFT JOIN billing_periods bp ON bp.organization_id = c.organization_id AND bp.id = c.billing_period_id
      WHERE c.organization_id = ${organizationId}::uuid AND ${where})
    SELECT chs.account_id, chs.person_id, chs.discipline_id, chs.is_fee, chs.is_late, chs.year, chs.month, chs.due_date, chs.amount_cents,
           COALESCE(adj.total, 0)::bigint AS adjusted, COALESCE(adj.has_void, false) AS has_void,
           COALESCE(adj.has_scholarship, false) AS has_scholarship,
           COALESCE(al.total, 0)::bigint AS paid, to_char(al.last_paid, 'YYYY-MM-DD') AS paid_on
    FROM chs
    LEFT JOIN (SELECT a.charge_id, SUM(a.amount_cents) AS total, bool_or(a.type = 'VOID') AS has_void,
                      bool_or(a.kind = 'SCHOLARSHIP') AS has_scholarship
               FROM charge_adjustments a WHERE a.organization_id = ${organizationId}::uuid
                 AND a.charge_id IN (SELECT id FROM chs) GROUP BY a.charge_id) adj ON adj.charge_id = chs.id
    LEFT JOIN (SELECT pa.charge_id, SUM(pa.amount_cents) AS total, max(${arDate(Prisma.sql`p.paid_at`)}) AS last_paid
               FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id
               WHERE pa.organization_id = ${organizationId}::uuid AND pa.charge_id IN (SELECT id FROM chs)
                 AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.payment_id = pa.payment_id)
               GROUP BY pa.charge_id) al ON al.charge_id = chs.id`;
}

/**
 * Miniatura del renglón «De la cuenta» de varias cuentas a la vez (la lista de deudores). Mismo criterio que
 * `accountLibreta`: lo del año que no es cuota de un integrante actual. Solo trae las cuentas que tienen algo.
 */
export async function accountTiras(
  tx: TenantTransaction, organizationId: string, accountIds: string[], year: number, today: string,
): Promise<Map<string, string>> {
  const rows = accountIds.length === 0 ? [] : await loadCharges(tx, organizationId, Prisma.sql`
    c.account_id = ANY(${accountIds}::uuid[]) AND COALESCE(bp.year, EXTRACT(YEAR FROM c.due_date)::int) = ${year}
    AND NOT (c.type IN ('FEE', 'LATE_FEE') AND bp.id IS NOT NULL AND EXISTS (
      SELECT 1 FROM people p WHERE p.organization_id = c.organization_id AND p.id = c.person_id AND p.account_id = c.account_id))`);
  if (rows.length === 0) return new Map();
  const issued = await issuedMonths(tx, organizationId, year);
  return new Map([...new Set(rows.map((r) => r.account_id))].map((accountId) => [
    accountId,
    worstPerMonth([toLine(null, '', rows.filter((r) => r.account_id === accountId), issued, today).months]),
  ]));
}

/** Meses del año ya emitidos (período distinto de abierto). */
async function issuedMonths(tx: TenantTransaction, organizationId: string, year: number): Promise<Set<number>> {
  const periods = await tx.billingPeriod.findMany({
    where: { organizationId, year, status: { not: 'OPEN' } },
    select: { month: true },
  });
  return new Set(periods.map((p) => p.month));
}

const toCharge = (r: CellRow): CellCharge => ({
  amountCents: r.amount_cents, adjustedCents: r.adjusted, hasVoid: r.has_void, hasScholarship: r.has_scholarship,
  paidCents: r.paid, lastPaidOn: r.paid_on, dueDate: formatDateOnly(r.due_date),
});

const remaining = (r: CellRow) => r.amount_cents - r.adjusted - r.paid;

/** Deuda y vencido, sumados cargo por cargo (un casillero puede juntar vencimientos distintos). */
const owed = (rows: readonly CellRow[], today: string): Owed => ({
  debtCents: rows.reduce((acc, r) => acc + remaining(r), 0n),
  overdueCents: rows.reduce((acc, r) => acc + (formatDateOnly(r.due_date) < today ? remaining(r) : 0n), 0n),
});

/** Como `owed`, con la parte de la deuda que son recargos por mora. */
const owedWithLateFees = (rows: readonly CellRow[], today: string) => ({
  ...owed(rows, today), lateFeeDebtCents: owed(rows.filter((r) => r.is_late), today).debtCents,
});

const addOwed = (list: readonly Owed[]): Owed => ({
  debtCents: list.reduce((acc, o) => acc + o.debtCents, 0n),
  overdueCents: list.reduce((acc, o) => acc + o.overdueCents, 0n),
});

function toLine(disciplineId: string | null, name: string, rows: readonly CellRow[], issued: Set<number>, today: string): LibretaLine {
  const months = Array.from({ length: 12 }, (_, i) => {
    const ofMonth = rows.filter((r) => r.month === i + 1);
    const cell = resolveCell(i + 1, ofMonth.filter((r) => !r.is_late).map(toCharge), issued.has(i + 1), today);
    const late = ofMonth.filter((r) => r.is_late);
    // El recargo se resuelve como un casillero aparte, con los mismos estados.
    return { ...cell, lateFee: late.length === 0 ? null : resolveCell(i + 1, late.map(toCharge), true, today) };
  });
  return {
    disciplineId, name, months,
    totals: { paidCents: rows.reduce((acc, r) => acc + r.paid, 0n), ...owedWithLateFees(rows, today) },
  };
}

/**
 * Arma la libreta de un conjunto de personas. Una persona tiene una fila de cuota social y una por cada
 * disciplina que tuvo cargos o inscripción vigente algún día del año. `loaded`: los cargos ya leídos (la libreta
 * de una familia o de un socio los lee todos, para el renglón de la cuenta y otros años).
 */
export async function buildLibretas(
  tx: TenantTransaction,
  organizationId: string,
  people: { id: string; firstName: string; lastName: string; status: string }[],
  year: number,
  today: string,
  loaded?: CellRow[],
): Promise<PersonLibreta[]> {
  const ids = people.map((p) => p.id);
  const first = new Date(`${year}-01-01T00:00:00.000Z`);
  const last = new Date(`${year}-12-31T00:00:00.000Z`);
  const [rows, issued, enrollments] = await Promise.all([
    loaded
      ? loaded.filter((r) => r.is_fee && r.year === year && r.person_id !== null && ids.includes(r.person_id))
      : ids.length === 0 ? [] : loadCharges(tx, organizationId,
          Prisma.sql`c.person_id = ANY(${ids}::uuid[]) AND c.type IN ('FEE', 'LATE_FEE') AND bp.year = ${year}`),
    issuedMonths(tx, organizationId, year),
    ids.length === 0
      ? []
      : tx.enrollment.findMany({
          where: { organizationId, personId: { in: ids }, startedOn: { lte: last }, OR: [{ endedOn: null }, { endedOn: { gte: first } }] },
          select: { personId: true, disciplineId: true },
        }),
  ]);
  const disciplineIds = new Set<string>();
  for (const r of rows) if (r.discipline_id) disciplineIds.add(r.discipline_id);
  for (const e of enrollments) disciplineIds.add(e.disciplineId);
  const names = new Map(
    disciplineIds.size === 0
      ? []
      : (await tx.discipline.findMany({
          where: { organizationId, id: { in: [...disciplineIds] } }, select: { id: true, name: true },
        })).map((d) => [d.id, d.name] as const),
  );

  return people.map((person) => {
    const mine = rows.filter((r) => r.person_id === person.id);
    const lineIds = new Set<string | null>([null]);
    for (const r of mine) lineIds.add(r.discipline_id);
    for (const e of enrollments) if (e.personId === person.id) lineIds.add(e.disciplineId);
    const lines: LibretaLine[] = [...lineIds]
      .sort((a, b) => (a === null ? -1 : b === null ? 1 : (names.get(a) ?? '').localeCompare(names.get(b) ?? '', 'es')))
      .map((disciplineId) => toLine(
        disciplineId,
        disciplineId === null ? 'Cuota social' : (names.get(disciplineId) ?? 'Disciplina'),
        mine.filter((r) => r.discipline_id === disciplineId),
        issued,
        today,
      ));
    return {
      personId: person.id,
      name: `${person.lastName}, ${person.firstName}`,
      status: person.status,
      lines,
      tira: worstPerMonth(lines.map((l) => l.months)),
    };
  });
}

const validYear = (year: number | undefined, today: string) => year ?? Number(today.slice(0, 4));

/** Libreta de una persona. 404 si no existe (o, como socio, si no es de su familia: la base no la deja ver). */
async function personLibreta(
  tx: TenantTransaction,
  organizationId: string,
  personId: string,
  options: { year?: number; today?: string } = {},
): Promise<Libreta> {
  const today = options.today ?? todayInArgentina();
  const year = validYear(options.year, today);
  const person = await tx.person.findFirst({
    where: { organizationId, id: personId },
    select: { id: true, firstName: true, lastName: true, status: true, accountId: true },
  });
  if (!person) throw notFound('No encontrado');
  const rows = await loadCharges(tx, organizationId, Prisma.sql`c.person_id = ${person.id}::uuid`);
  const people = await buildLibretas(tx, organizationId, [person], year, today, rows);
  const otherYears = owedWithLateFees(rows.filter((r) => !(r.is_fee && r.year === year)), today);
  const totals = addOwed([...people.flatMap((p) => p.lines.map((l) => l.totals)), otherYears]);
  const advances = (await listAdvances(tx, organizationId, { accountId: person.accountId, year }))
    .filter((a) => a.personId === null || a.personId === person.id);
  return { year, today, accountId: person.accountId, people: people.map((p) => ({ ...p, totals })), accountLine: null, otherYears, totals, advances };
}

/** Libreta de toda la familia (la cuenta). */
async function accountLibreta(
  tx: TenantTransaction,
  organizationId: string,
  accountId: string,
  options: { year?: number; today?: string } = {},
): Promise<Libreta> {
  const today = options.today ?? todayInArgentina();
  const year = validYear(options.year, today);
  const account = await tx.account.findFirst({ where: { organizationId, id: accountId }, select: { id: true } });
  if (!account) throw notFound('No encontrado');
  const family = await tx.person.findMany({
    where: { organizationId, accountId },
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
    select: { id: true, firstName: true, lastName: true, status: true },
  });
  // Por cuenta y no por persona: un socio que se cambió de cuenta deja sus cargos viejos en la anterior.
  const rows = await loadCharges(tx, organizationId, Prisma.sql`c.account_id = ${accountId}::uuid`);
  const people = await buildLibretas(tx, organizationId, family, year, today, rows);
  const members = new Set(family.map((p) => p.id));
  const loose = rows.filter((r) => r.year === year && !(r.is_fee && r.person_id !== null && members.has(r.person_id)));
  const accountLine = loose.length === 0
    ? null
    : toLine(null, 'De la cuenta', loose, await issuedMonths(tx, organizationId, year), today);
  const otherYears = owedWithLateFees(rows.filter((r) => r.year !== year), today);
  const totals = addOwed([...people.flatMap((p) => p.lines.map((l) => l.totals)), ...(accountLine ? [accountLine.totals] : []), otherYears]);
  const withTotals = people.map((p) => ({ ...p, totals: owed(rows.filter((r) => r.person_id === p.personId), today) }));
  const advances = await listAdvances(tx, organizationId, { accountId, year });
  return { year, today, accountId, people: withTotals, accountLine, otherYears, totals, advances };
}

type LibretaOptions = { year?: number; today?: string };

/** Libreta de una persona. Sin loops anidados: el plan es el mismo con o sin estadísticas al día (ver `withHashJoins`). */
export const getPersonLibreta = (tx: TenantTransaction, organizationId: string, personId: string, options: LibretaOptions = {}): Promise<Libreta> =>
  withHashJoins(tx, () => personLibreta(tx, organizationId, personId, options));

/** Libreta de toda una cuenta (la familia). */
export const getAccountLibreta = (tx: TenantTransaction, organizationId: string, accountId: string, options: LibretaOptions = {}): Promise<Libreta> =>
  withHashJoins(tx, () => accountLibreta(tx, organizationId, accountId, options));
