import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { notFound } from '../../shared/errors/http-error';
import { formatDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { arDate, withHashJoins } from './ledger-sql';
import { type CellCharge, type LibretaCell, resolveCell, worstPerMonth } from './libreta-cell';

/**
 * Libreta anual: por persona, una fila por cuota (la social y una por disciplina) y doce casilleros. Todo se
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
  months: LibretaCell[];
  totals: { paidCents: bigint; debtCents: bigint; overdueCents: bigint };
}

export interface PersonLibreta {
  personId: string;
  name: string;
  status: string;
  lines: LibretaLine[];
  /** El peor estado de cada mes entre todas sus cuotas (la miniatura de la lista). */
  tira: string;
}

export interface Libreta {
  year: number;
  today: string;
  accountId: string | null;
  people: PersonLibreta[];
}

interface CellRow {
  person_id: string;
  discipline_id: string | null;
  month: number;
  due_date: Date;
  amount_cents: bigint;
  adjusted: bigint;
  has_void: boolean;
  has_scholarship: boolean;
  paid: bigint;
  paid_on: string | null;
}

/** Cuotas (tipo cuota) de las personas en un año, con ajustes y pagos agregados una sola vez. */
export async function loadCells(tx: TenantTransaction, organizationId: string, personIds: string[], year: number) {
  if (personIds.length === 0) return [];
  return tx.$queryRaw<CellRow[]>`
    WITH chs AS MATERIALIZED (
      SELECT c.id, c.person_id, c.discipline_id, c.due_date, c.amount_cents, bp.month
      FROM charges c
      JOIN billing_periods bp ON bp.organization_id = c.organization_id AND bp.id = c.billing_period_id
      WHERE c.organization_id = ${organizationId}::uuid AND c.person_id = ANY(${personIds}::uuid[])
        AND c.type = 'FEE' AND bp.year = ${year})
    SELECT chs.person_id, chs.discipline_id, chs.month, chs.due_date, chs.amount_cents,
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

const sum = (cells: LibretaCell[], pick: (c: LibretaCell) => bigint) => cells.reduce((acc, c) => acc + pick(c), 0n);

/**
 * Arma la libreta de un conjunto de personas. Una persona tiene una fila de cuota social y una por cada
 * disciplina que tuvo cargos o inscripción vigente algún día del año.
 */
export async function buildLibretas(
  tx: TenantTransaction,
  organizationId: string,
  people: { id: string; firstName: string; lastName: string; status: string }[],
  year: number,
  today: string,
): Promise<PersonLibreta[]> {
  const ids = people.map((p) => p.id);
  const first = new Date(`${year}-01-01T00:00:00.000Z`);
  const last = new Date(`${year}-12-31T00:00:00.000Z`);
  const [rows, issued, enrollments] = await Promise.all([
    loadCells(tx, organizationId, ids, year),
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
      .map((disciplineId) => {
        const months = Array.from({ length: 12 }, (_, i) => {
          const month = i + 1;
          const charges = mine.filter((r) => r.discipline_id === disciplineId && r.month === month).map(toCharge);
          return resolveCell(month, charges, issued.has(month), today);
        });
        return {
          disciplineId,
          name: disciplineId === null ? 'Cuota social' : (names.get(disciplineId) ?? 'Disciplina'),
          months,
          totals: {
            paidCents: sum(months, (c) => c.paidCents),
            debtCents: sum(months, (c) => c.remainingCents),
            overdueCents: sum(months, (c) => (c.overdue ? c.remainingCents : 0n)),
          },
        };
      });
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
  const people = await buildLibretas(tx, organizationId, [person], year, today);
  return { year, today, accountId: person.accountId, people };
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
  const family = await tx.person.findMany({
    where: { organizationId, accountId },
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
    select: { id: true, firstName: true, lastName: true, status: true },
  });
  if (family.length === 0) throw notFound('No encontrado');
  return { year, today, accountId, people: await buildLibretas(tx, organizationId, family, year, today) };
}

type LibretaOptions = { year?: number; today?: string };

/** Libreta de una persona. Sin loops anidados: el plan es el mismo con o sin estadísticas al día (ver `withHashJoins`). */
export const getPersonLibreta = (tx: TenantTransaction, organizationId: string, personId: string, options: LibretaOptions = {}): Promise<Libreta> =>
  withHashJoins(tx, () => personLibreta(tx, organizationId, personId, options));

/** Libreta de toda una cuenta (la familia). */
export const getAccountLibreta = (tx: TenantTransaction, organizationId: string, accountId: string, options: LibretaOptions = {}): Promise<Libreta> =>
  withHashJoins(tx, () => accountLibreta(tx, organizationId, accountId, options));
