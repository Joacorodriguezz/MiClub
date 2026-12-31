import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { type AccountPerson, accountHolder } from '../memberships/card-status';

export interface NoticePerson extends AccountPerson { firstName: string }

const list = (names: readonly string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} y ${names.at(-1)}` : names.join(''));

/**
 * Mensaje de cobranza. Le habla a quien lo va a leer: al socio o, si comparten la cuenta, al adulto responsable
 * (`accountHolder`). Un menor no recibe un reclamo a su nombre: ahí se nombra al socio y se saluda sin nombre.
 */
export function collectionText({ club, people, amount, link, today }: {
  club: string; people: readonly NoticePerson[]; amount: string; link: string | null; today: string;
}): string {
  const reader = people.find((p) => p.id === accountHolder(people, today));
  const owes = reader && people.length === 1 ? 'Tenés' : people.length > 1 ? `La cuenta de ${list(people.map((p) => p.firstName))} tiene`
    : people.length === 1 ? `${people[0]!.firstName} tiene` : 'La cuenta tiene';
  return `¡Hola${reader ? `, ${reader.firstName}` : ''}! Te escribimos de ${club}. ${owes} un saldo pendiente de ${amount}.${
    link ? ` Podés ver el detalle y pagar acá: ${link}` : ''}`;
}

/** Quiénes están hoy en cada cuenta. Si se fueron todos, los que estuvieron: la deuda sigue siendo de ellos. */
export async function accountPeople(tx: TenantTransaction, organizationId: string, accountIds: string[]): Promise<Map<string, NoticePerson[]>> {
  const rows = await tx.person.findMany({
    where: { organizationId, accountId: { in: accountIds } }, orderBy: [{ birthDate: 'asc' }, { id: 'asc' }],
    select: {
      id: true, accountId: true, firstName: true, birthDate: true, status: true,
      userLinks: { where: { relation: 'TITULAR', revokedAt: null }, select: { id: true }, take: 1 },
    },
  });
  return new Map(accountIds.map((id) => {
    const all = rows.filter((p) => p.accountId === id);
    const current = all.filter((p) => p.status !== 'INACTIVE');
    return [id, (current.length > 0 ? current : all).map((p) => ({ id: p.id, firstName: p.firstName, birthDate: p.birthDate, titular: p.userLinks.length > 0 }))];
  }));
}
