import { createHash } from 'node:crypto';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { type AdvanceSlot, type AdvanceView, slotKey } from '../finance/advances';
import type { AdvanceOption } from '../finance/advances.service';

/**
 * Lo que ve cada uno de un adelanto. Son listas explícitas: un campo nuevo no sale solo.
 *
 * El link público no lleva sesión: nombre de pila, mes, disciplina e importe, y una referencia opaca para elegir.
 */
export const optionRef = (accountId: string, slot: AdvanceSlot) =>
  createHash('sha256').update(`${accountId}|${slotKey(slot)}`).digest('hex').slice(0, 32);

export const publicOption = (accountId: string, o: AdvanceOption, firstNames: ReadonlyMap<string, string>) => ({
  ref: optionRef(accountId, o),
  year: o.year,
  month: o.month,
  firstName: (o.personId && firstNames.get(o.personId)) || null,
  disciplineName: o.disciplineName,
  amountCents: o.amountCents,
  available: o.status === 'AVAILABLE',
});

export const publicAdvance = (a: AdvanceView, firstNames: ReadonlyMap<string, string>) => ({
  year: a.year,
  month: a.month,
  firstName: (a.personId && firstNames.get(a.personId)) || null,
  disciplineName: a.disciplineName,
  amountCents: a.amountCents,
  priceFrozen: a.priceFrozen,
});

/** El socio ve lo suyo; la cuenta ya la sabe. */
export const memberAdvance = (a: AdvanceView) => ({
  id: a.id, paymentId: a.paymentId, year: a.year, month: a.month, personId: a.personId, disciplineId: a.disciplineId,
  personName: a.personName, disciplineName: a.disciplineName, amountCents: a.amountCents,
  appliedCents: a.appliedCents, heldCents: a.heldCents, status: a.status, priceFrozen: a.priceFrozen,
});

/** Una cuenta de una sola persona se muestra como «Nombre I.»; una familia, con el nombre de la cuenta. */
export async function publicAccountName(tx: TenantTransaction, organizationId: string, accountId: string, name: string) {
  const people = await tx.person.findMany({
    where: { organizationId, accountId, status: { not: 'INACTIVE' } }, select: { firstName: true, lastName: true }, take: 2,
  });
  // Sin nadie vigente se mira igual a quién era: «Apellido, Nombre» no sale.
  const list = people.length > 0 ? people : await tx.person.findMany({
    where: { organizationId, accountId }, select: { firstName: true, lastName: true }, take: 2,
  });
  const [only] = list;
  return list.length === 1 && only ? `${only.firstName} ${only.lastName.charAt(0).toUpperCase()}.` : name;
}
