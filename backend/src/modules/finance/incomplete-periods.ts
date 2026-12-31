import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { formatDateOnly } from '../../shared/utils/dates';
import { monthBounds } from './billing-months';
import { getJoinProration } from './collection-rules.service';
import { usesDisciplines } from './discipline-billing.service';
import { feeEnrollments, feePeople, feePrices } from './fee-sources';
import { freshAccountFees, freshDisciplineFees, type IssuedFee } from './fresh-fees';

/** Meses emitidos, del más nuevo al más viejo, en los que se busca si quedó alguien sin cuota. */
const INCOMPLETE_LOOKBACK = 12;

/**
 * Meses ya emitidos en los que falta emitir alguna cuota (alguien se sumó después, o falta un precio). Da lo mismo que
 * pedir el resumen de emisión de cada mes, pero lee el padrón, las inscripciones y lo emitido una sola vez.
 */
export async function listIncompletePeriods(tx: TenantTransaction, organizationId: string) {
  const periods = await tx.billingPeriod.findMany({
    where: { organizationId, status: 'ISSUED' }, orderBy: [{ year: 'desc' }, { month: 'desc' }], take: INCOMPLETE_LOOKBACK,
  });
  if (periods.length === 0) return [];
  const newest = periods[0]!;
  const oldest = periods[periods.length - 1]!;
  const people = await feePeople(tx, organizationId);
  const enrollments = await feeEnrollments(
    tx, organizationId, monthBounds(oldest.year, oldest.month).first, monthBounds(newest.year, newest.month).last,
  );
  const rule = await getJoinProration(tx, organizationId);
  const disciplines = await usesDisciplines(tx, organizationId);
  const charges = await tx.$queryRaw<(IssuedFee & { periodId: string })[]>`
    SELECT billing_period_id AS "periodId", account_id AS "accountId", person_id AS "personId",
           enrollment_id AS "enrollmentId", discipline_id AS "disciplineId", member_ids AS "memberIds"
    FROM charges
    WHERE organization_id = ${organizationId}::uuid AND type = 'FEE' AND billing_period_id = ANY(${periods.map((p) => p.id)}::uuid[])`;
  const issuedIn = new Map<string, IssuedFee[]>(periods.map((p) => [p.id, []]));
  for (const charge of charges) issuedIn.get(charge.periodId)!.push(charge);

  const incomplete: { id: string; missingCount: number }[] = [];
  for (const period of periods) {
    const issued = issuedIn.get(period.id)!;
    const prices = await feePrices(tx, organizationId, formatDateOnly(period.dueDate));
    // El mismo criterio que `billingModeOf`: un mes ya emitido se completa como se emitió.
    const byPerson = issued.length > 0 ? issued.some((c) => c.personId !== null) : disciplines;
    const { fees, categoriesWithoutPrice } = byPerson
      ? freshDisciplineFees({ period, people, enrollments, prices, issued, rule })
      : freshAccountFees({ period, people, prices, issued, rule });
    if (fees.length > 0 || categoriesWithoutPrice.length > 0) incomplete.push({ id: period.id, missingCount: fees.length });
  }
  return incomplete;
}
