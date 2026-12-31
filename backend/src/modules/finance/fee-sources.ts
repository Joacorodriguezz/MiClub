import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { formatDateOnly } from '../../shared/utils/dates';
import type { FeeEnrollment, FeePerson, FeePrice } from './fresh-fees';

/** Lo que hace falta leer para saber qué cuotas corresponden (ver `fresh-fees.ts`). */

/** Socios activos, por apellido. Incluye a los que ingresaron después: cada mes descarta los suyos. */
export async function feePeople(tx: TenantTransaction, organizationId: string, accountId?: string): Promise<(FeePerson & { birthDate: string | null })[]> {
  const people = await tx.person.findMany({
    where: { organizationId, ...(accountId ? { accountId } : {}), status: 'ACTIVE', account: { deletedAt: null } },
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    select: {
      id: true, accountId: true, firstName: true, lastName: true, categoryId: true, birthDate: true, joinedOn: true, createdAt: true,
      account: { select: { name: true } }, category: { select: { name: true } },
    },
  });
  return people.map(({ account, category, birthDate, joinedOn, ...p }) => ({
    ...p, accountName: account.name, categoryName: category.name, joinedOn: formatDateOnly(joinedOn),
    birthDate: birthDate && formatDateOnly(birthDate),
  }));
}

/** Inscripciones vigentes en algún momento entre dos fechas. */
export async function feeEnrollments(
  tx: TenantTransaction, organizationId: string, from: string, to: string, accountId?: string,
): Promise<FeeEnrollment[]> {
  const enrollments = await tx.enrollment.findMany({
    where: {
      organizationId, ...(accountId ? { person: { accountId } } : {}), startedOn: { lte: new Date(`${to}T00:00:00.000Z`) },
      OR: [{ endedOn: null }, { endedOn: { gte: new Date(`${from}T00:00:00.000Z`) } }],
    },
    select: { id: true, personId: true, disciplineId: true, startedOn: true, endedOn: true, discipline: { select: { name: true } } },
  });
  return enrollments.map(({ discipline, startedOn, endedOn, ...e }) => ({
    ...e, disciplineName: discipline.name, startedOn: formatDateOnly(startedOn), endedOn: endedOn && formatDateOnly(endedOn),
  }));
}

/** El precio vigente al vencimiento, por disciplina y tipo de socio; si todavía no regía ninguno, el primero cargado. */
export async function feePrices(tx: TenantTransaction, organizationId: string, dueDate: string): Promise<FeePrice[]> {
  const rows = await tx.$queryRaw<{ discipline_id: string | null; category_id: string; amount_cents: bigint; billing_months: number[] | null }[]>`
    SELECT DISTINCT ON (discipline_id, category_id) discipline_id, category_id, amount_cents, billing_months
    FROM category_prices WHERE organization_id = ${organizationId}::uuid
    ORDER BY discipline_id, category_id, (valid_from <= ${dueDate}::date) DESC,
             CASE WHEN valid_from <= ${dueDate}::date THEN valid_from END DESC,
             valid_from ASC, created_at DESC`;
  return rows.map((r) => ({ disciplineId: r.discipline_id, categoryId: r.category_id, cents: r.amount_cents, months: r.billing_months }));
}
