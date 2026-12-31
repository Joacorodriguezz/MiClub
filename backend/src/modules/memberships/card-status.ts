import { Prisma } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { todayInArgentina } from '../../shared/utils/dates';
import { derivedCategory } from '../finance/debtors.service';
import { chargeLedger, withHashJoins } from '../finance/ledger-sql';
import { currentSeason } from '../sports/sports.service';

export interface AccountPerson {
  id: string;
  birthDate: Date | null;
  /** Figura como titular: el club le dio acceso a la app con «Es el titular». */
  titular?: boolean;
}

/**
 * A quién se le atribuye lo que es de la cuenta y no de una persona (una cuota por familia, un cargo suelto): a quien
 * figura como titular y, si no figura nadie, al adulto de más edad. Un menor nunca carga con eso, ni aunque figure
 * como titular (es la opción que viene elegida al invitar). Si no se puede saber porque faltan fechas de nacimiento,
 * a nadie: es preferible no marcar a un chico por error. Quien verifica el carnet ve que la familia debe (`familyDebt`).
 */
export function accountHolder(people: readonly AccountPerson[], today: string): string | null {
  const adultBefore = `${Number(today.slice(0, 4)) - 18}${today.slice(4)}`;
  const born = (p: AccountPerson) => p.birthDate?.toISOString().slice(0, 10) ?? null;
  const eldest = (list: readonly AccountPerson[]) => {
    const adults = list
      .filter((p) => born(p) !== null && born(p)! <= adultBefore)
      .sort((a, b) => born(a)!.localeCompare(born(b)!) || a.id.localeCompare(b.id));
    if (adults[0]) return adults[0].id;
    // Una sola persona posible y sin fecha: es ella.
    return list.length === 1 && list[0]!.birthDate === null ? list[0]!.id : null;
  };
  return eldest(people.filter((p) => p.titular)) ?? eldest(people);
}

export interface CardDetails {
  /** Sin cuotas vencidas PROPIAS: lo que deba un hermano no cuenta. Derivado del ledger (regla 5). */
  upToDate: boolean;
  /** Hay un cargo vencido de la cuenta y no se sabe de quién es: no marca a nadie, pero el equipo lo tiene que ver. */
  familyDebt: boolean;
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
    select: { id: true, accountId: true, birthDate: true, userLinks: { where: { relation: 'TITULAR', revokedAt: null }, select: { id: true }, take: 1 } },
  });
  const holders = new Map(accountIds.map((id) => [
    id, accountHolder(family.filter((p) => p.accountId === id).map((p) => ({ ...p, titular: p.userLinks.length > 0 })), today),
  ]));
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
    familyDebt: holders.get(p.accountId) === null && overdue.some((o) => o.person_id === null && o.account_id === p.accountId),
    sports: sports.filter((s) => s.person_id === p.id).map((s) => s.label),
  }]));
}
