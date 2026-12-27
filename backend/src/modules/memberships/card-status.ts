import { Prisma } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { todayInArgentina } from '../../shared/utils/dates';
import { derivedCategory } from '../finance/debtors.service';
import { chargeLedger, withHashJoins } from '../finance/ledger-sql';
import { currentSeason } from '../sports/sports.service';

interface FamilyMember {
  id: string;
  birthDate: Date | null;
}

/**
 * A quién se le atribuye lo que es de la cuenta y no de una persona (una cuota por familia, un cargo suelto): al
 * titular, que es el adulto de más edad de la cuenta. Un menor nunca carga con eso. Si no se sabe de ningún adulto
 * porque faltan fechas de nacimiento, solo se le atribuye a quien está solo en la cuenta; si son varios, a nadie: es
 * preferible no marcar a un chico por error, y la deuda se sigue viendo en la ficha de la familia.
 */
export function accountHolder(people: readonly FamilyMember[], today: string): string | null {
  const adultBefore = `${Number(today.slice(0, 4)) - 18}${today.slice(4)}`;
  const born = (p: FamilyMember) => p.birthDate?.toISOString().slice(0, 10) ?? null;
  const adults = people
    .filter((p) => born(p) !== null && born(p)! <= adultBefore)
    .sort((a, b) => born(a)!.localeCompare(born(b)!) || a.id.localeCompare(b.id));
  if (adults[0]) return adults[0].id;
  return people.length === 1 && people[0]!.birthDate === null ? people[0]!.id : null;
}

export interface CardDetails {
  /** Sin cuotas vencidas PROPIAS: lo que deba un hermano no cuenta. Derivado del ledger (regla 5). */
  upToDate: boolean;
  /** Disciplina con su categoría por edad, si la tiene: «Fútbol Quinta». */
  sports: string[];
}

/** Lo que muestra un carnet además del nombre, para varias personas de un club. Corre como club (`withTenant`). */
export async function cardDetails(
  tx: TenantTransaction, organizationId: string, personIds: string[], today: string = todayInArgentina(),
): Promise<Map<string, CardDetails>> {
  if (personIds.length === 0) return new Map();
  const people = await tx.person.findMany({ where: { organizationId, id: { in: personIds } }, select: { id: true, accountId: true } });
  const accountIds = [...new Set(people.map((p) => p.accountId))];
  const family = await tx.person.findMany({
    where: { organizationId, accountId: { in: accountIds }, status: { not: 'INACTIVE' } },
    select: { id: true, accountId: true, birthDate: true },
  });
  const holders = new Map(accountIds.map((id) => [id, accountHolder(family.filter((p) => p.accountId === id), today)]));
  // Quien cambió de cuenta puede tener cuotas suyas en la anterior.
  const charged = await tx.charge.findMany({
    where: { organizationId, personId: { in: personIds } }, distinct: ['accountId'], select: { accountId: true },
  });
  const ledgerAccounts = [...new Set([...accountIds, ...charged.map((c) => c.accountId)])];
  const overdue = await withHashJoins(tx, () => tx.$queryRaw<{ person_id: string | null; account_id: string }[]>`
    SELECT DISTINCT l.person_id, l.account_id FROM (${chargeLedger(
      organizationId, Prisma.sql`AND c.account_id = ANY(${ledgerAccounts}::uuid[]) AND c.due_date < ${today}::date`, ledgerAccounts,
    )}) l WHERE l.outstanding > 0`);
  const seasonId = (await currentSeason(tx, organizationId, today))?.id ?? null;
  const sports = await tx.$queryRaw<{ person_id: string; label: string }[]>`
    SELECT DISTINCT e.person_id, concat_ws(' ', d.name, ${derivedCategory(seasonId)}) AS label
    FROM enrollments e
    JOIN people p ON p.organization_id = e.organization_id AND p.id = e.person_id
    JOIN disciplines d ON d.organization_id = e.organization_id AND d.id = e.discipline_id
    WHERE e.organization_id = ${organizationId}::uuid AND e.person_id = ANY(${personIds}::uuid[])
      AND e.started_on <= ${today}::date AND (e.ended_on IS NULL OR e.ended_on >= ${today}::date)
    ORDER BY label`;
  return new Map(people.map((p) => [p.id, {
    upToDate: !overdue.some((o) => o.person_id === p.id
      || (o.person_id === null && o.account_id === p.accountId && holders.get(p.accountId) === p.id)),
    sports: sports.filter((s) => s.person_id === p.id).map((s) => s.label),
  }]));
}
