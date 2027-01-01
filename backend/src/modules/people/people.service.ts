import type { Person, PersonStatus } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { badRequest, conflict, isUniqueViolation, notFound } from '../../shared/errors/http-error';
import { formatDateOnly, parseDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { normalizeDni } from '../../shared/utils/text';
import { audit } from '../audit/audit.service';
import { monthsOf, normalizeMonths } from '../finance/pricing.service';

export interface NewPerson {
  firstName: string;
  lastName: string;
  categoryId: string;
  dni?: string | null;
  birthDate?: Date | null;
  joinedOn?: Date | null;
  phone?: string | null; email?: string | null;
  emergencyName?: string | null; emergencyRelation?: string | null; emergencyPhone?: string | null;
}

const missingDni = (name: string) =>
  badRequest(`El DNI de ${name} es obligatorio: completalo para guardar`);

const duplicatedDni = () => conflict('Ya hay un socio con ese DNI en el club');

const personAuditData = ({ cardCode: _cardCode, emergencyName, emergencyPhone, emergencyRelation: _emergencyRelation, ...person }: Person) => ({
  ...person,
  emergencyContact: emergencyName && emergencyPhone ? 'cargado' : 'sin cargar',
});

const emergencyContactChanged = (before: Person, after: Person) =>
  before.emergencyName !== after.emergencyName || before.emergencyPhone !== after.emergencyPhone || before.emergencyRelation !== after.emergencyRelation;

/** Compara normalizado contra lo guardado: quedan valores viejos con ceros o puntos que el índice único no ve. */
async function assertDniFree(tx: TenantTransaction, organizationId: string, dni: string, exceptPersonId?: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM people
    WHERE organization_id = ${organizationId}::uuid AND dni IS NOT NULL AND status <> 'INACTIVE'
      AND ltrim(regexp_replace(upper(regexp_replace(dni, '[.[:space:]-]', '', 'g')), '^DNI:?', ''), '0') = ${dni}`;
  if (rows.some((r) => r.id !== exceptPersonId)) throw duplicatedDni();
}

async function requireCategory(tx: TenantTransaction, organizationId: string, id: string) {
  const category = await tx.category.findFirst({ where: { organizationId, id, deletedAt: null } });
  if (!category) throw badRequest('La categoría no existe en este club');
}

export async function requireAccount(tx: TenantTransaction, organizationId: string, id: string) {
  const account = await tx.account.findFirst({ where: { organizationId, id, deletedAt: null } });
  if (!account) throw notFound('Cuenta inexistente');
  return account;
}

/** Nombre de la cuenta: la persona, o "Familia X" si son varias. */
export function accountName(people: { firstName: string; lastName: string }[]): string {
  const [first] = people;
  if (!first) throw badRequest('La cuenta necesita al menos un socio');
  return people.length === 1 ? `${first.lastName}, ${first.firstName}` : `Familia ${first.lastName}`;
}

/**
 * Deja el nombre de la cuenta como el de su única persona: «Familia Acosta» no queda para quien está solo, y un nombre
 * corregido en la ficha se corrige también en los avisos y los comprobantes. Un nombre que eligió el club no se toca:
 * solo cambia si es exactamente el que se arma solo.
 */
async function syncAccountName(tx: TenantTransaction, organizationId: string, accountId: string, userId: string, previous?: string) {
  const account = await tx.account.findFirst({ where: { organizationId, id: accountId, deletedAt: null } });
  const people = await tx.person.findMany({ where: { organizationId, accountId }, select: { firstName: true, lastName: true, status: true } });
  const current = people.filter((p) => p.status !== 'INACTIVE');
  const [only, ...others] = current.length > 0 ? current : people;
  if (!account || !only || others.length > 0) return;
  const name = accountName([only]);
  if (account.name === name || (account.name !== previous && account.name !== `Familia ${only.lastName}`)) return;
  const after = await tx.account.update({ where: { organizationId_id: { organizationId, id: accountId } }, data: { name } });
  await audit(tx, organizationId, { userId, entity: 'account', entityId: accountId, action: 'update', before: account, after });
}

export async function addPerson(
  tx: TenantTransaction,
  organizationId: string,
  accountId: string,
  input: NewPerson,
  userId: string,
): Promise<Person> {
  await requireAccount(tx, organizationId, accountId);
  await requireCategory(tx, organizationId, input.categoryId);
  const dni = normalizeDni(input.dni);
  if (!dni) throw missingDni(`${input.firstName} ${input.lastName}`);
  await assertDniFree(tx, organizationId, dni);
  try {
    const person = await tx.person.create({
      data: {
        organizationId,
        accountId,
        categoryId: input.categoryId,
        firstName: input.firstName,
        lastName: input.lastName,
        dni,
        birthDate: input.birthDate ?? null,
        phone: input.phone ?? null, email: input.email ?? null,
        emergencyName: input.emergencyName ?? null, emergencyRelation: input.emergencyRelation ?? null, emergencyPhone: input.emergencyPhone ?? null,
        joinedOn: input.joinedOn ?? parseDateOnly(todayInArgentina(), 'joinedOn'),
      },
    });
    await audit(tx, organizationId, { userId, entity: 'person', entityId: person.id, action: 'create', after: personAuditData(person) });
    return person;
  } catch (err) {
    if (isUniqueViolation(err)) throw duplicatedDni();
    throw err;
  }
}

export async function createAccount(
  tx: TenantTransaction,
  organizationId: string,
  input: { name?: string | null; phone?: string | null; email?: string | null; people: NewPerson[] },
  userId: string,
) {
  const account = await tx.account.create({
    data: {
      organizationId,
      name: input.name ?? accountName(input.people),
      phone: input.phone ?? null,
      email: input.email ?? null,
    },
  });
  await audit(tx, organizationId, { userId, entity: 'account', entityId: account.id, action: 'create', after: account });
  for (const person of input.people) {
    await addPerson(tx, organizationId, account.id, person, userId);
  }
  return account;
}

export async function updateAccount(
  tx: TenantTransaction,
  organizationId: string,
  id: string,
  data: { name?: string; phone?: string | null; email?: string | null },
  userId: string,
) {
  const before = await requireAccount(tx, organizationId, id);
  const after = await tx.account.update({ where: { organizationId_id: { organizationId, id } }, data });
  await audit(tx, organizationId, { userId, entity: 'account', entityId: id, action: 'update', before, after });
  return after;
}

export type PersonChanges = Partial<NewPerson> & { status?: PersonStatus; accountId?: string };

export async function updatePerson(
  tx: TenantTransaction,
  organizationId: string,
  id: string,
  changes: PersonChanges,
  userId: string,
): Promise<Person> {
  const before = await tx.person.findFirst({ where: { organizationId, id } });
  if (!before) throw notFound('Socio inexistente');
  if (before.status === 'INACTIVE') {
    throw conflict('El socio está dado de baja: conserva su historia y no se edita. Si vuelve, se da de alta de nuevo');
  }
  // Sin DNI no se guarda ninguna edición de datos. Cambiar solo el estado (suspender, dar de baja) sí se puede:
  // los socios cargados antes de que fuera obligatorio no se bloquean.
  if (changes.dni !== undefined && !normalizeDni(changes.dni)) throw missingDni(`${before.firstName} ${before.lastName}`);
  const editsData = Object.entries(changes).some(([key, value]) => key !== 'status' && value !== undefined);
  if (editsData && !(changes.dni ?? before.dni)) throw missingDni(`${before.firstName} ${before.lastName}`);
  if (changes.categoryId) await requireCategory(tx, organizationId, changes.categoryId);
  if (changes.birthDate === null) {
    // De la fecha de nacimiento sale la categoría deportiva: sin ella no puede haber inscripciones vigentes.
    const open = await tx.enrollment.count({ where: { organizationId, personId: id, endedOn: null } });
    if (open > 0) throw conflict('El socio tiene inscripciones vigentes: no se le puede quitar la fecha de nacimiento');
  }
  if (changes.accountId) await requireAccount(tx, organizationId, changes.accountId);
  const { joinedOn, dni, ...rest } = changes;
  // Solo si cambia: una ficha que ya chocaba de antes se puede seguir editando.
  const next = dni ? normalizeDni(dni)! : null;
  if (next && next !== (normalizeDni(before.dni) ?? before.dni)) await assertDniFree(tx, organizationId, next, id);
  try {
    const after = await tx.person.update({
      where: { id, organizationId },
      data: {
        ...rest,
        ...(dni ? { dni: normalizeDni(dni)! } : {}),
        ...(joinedOn ? { joinedOn } : {}),
        ...(changes.status === 'INACTIVE' ? { leftOn: parseDateOnly(todayInArgentina(), 'leftOn') } : {}),
      },
    });
    const beforeAudit = personAuditData(before);
    const afterAudit = personAuditData(after);
    if (emergencyContactChanged(before, after) && before.emergencyName && before.emergencyPhone && after.emergencyName && after.emergencyPhone) {
      afterAudit.emergencyContact = 'cambió';
    }
    await audit(tx, organizationId, { userId, entity: 'person', entityId: id, action: 'update', before: beforeAudit, after: afterAudit });
    for (const accountId of new Set([before.accountId, after.accountId])) {
      await syncAccountName(tx, organizationId, accountId, userId, accountName([before]));
    }
    return after;
  } catch (err) {
    if (isUniqueViolation(err)) throw duplicatedDni();
    throw err;
  }
}

export async function createCategory(
  tx: TenantTransaction,
  organizationId: string,
  input: { name: string; amountCents: bigint; validFrom?: Date | null },
  userId: string,
) {
  let category;
  try {
    category = await tx.category.create({ data: { organizationId, name: input.name } });
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('Ya existe una categoría con ese nombre');
    throw err;
  }
  await audit(tx, organizationId, { userId, entity: 'category', entityId: category.id, action: 'create', after: category });
  await setPrice(tx, organizationId, category.id, input.amountCents, input.validFrom ?? null, userId);
  return category;
}

/**
 * Precio de la cuota social de una categoría de socio (sin disciplina). Un cambio de precio es
 * una fila nueva: los cargos ya emitidos no cambian. `months` son los meses en que se cobra
 * (por defecto, todo el año).
 */
export async function setPrice(
  tx: TenantTransaction,
  organizationId: string,
  categoryId: string,
  amountCents: bigint,
  validFrom: Date | null,
  userId: string,
  months: number[] | null = null,
) {
  await requireCategory(tx, organizationId, categoryId);
  const billingMonths = normalizeMonths(months);
  const price = await tx.categoryPrice.create({
    data: {
      organizationId,
      categoryId,
      amountCents,
      validFrom: validFrom ?? parseDateOnly(todayInArgentina(), 'validFrom'),
      createdByUserId: userId,
      ...(billingMonths ? { billingMonths } : {}),
    },
  });
  await audit(tx, organizationId, { userId, entity: 'category', entityId: categoryId, action: 'set-price', after: price });
  return price;
}

/** Precio vigente a una fecha por categoría. A igual fecha gana el último cargado. */
export async function pricesAt(
  tx: TenantTransaction,
  organizationId: string,
  date: string,
): Promise<Map<string, bigint>> {
  const rows = await tx.$queryRaw<{ category_id: string; amount_cents: bigint }[]>`
    SELECT DISTINCT ON (category_id) category_id, amount_cents
    FROM category_prices
    WHERE organization_id = ${organizationId}::uuid AND valid_from <= ${date}::date AND discipline_id IS NULL
    ORDER BY category_id, valid_from DESC, created_at DESC`;
  return new Map(rows.map((row) => [row.category_id, row.amount_cents]));
}

export async function listCategories(tx: TenantTransaction, organizationId: string) {
  const [categories, current] = await Promise.all([
    tx.category.findMany({
      where: { organizationId, deletedAt: null },
      orderBy: { name: 'asc' },
      include: {
        prices: { where: { disciplineId: null }, orderBy: [{ validFrom: 'desc' }, { createdAt: 'desc' }] },
        _count: { select: { people: { where: { status: { not: 'INACTIVE' } } } } },
      },
    }),
    pricesAt(tx, organizationId, todayInArgentina()),
  ]);
  return categories.map((c) => ({
    id: c.id,
    name: c.name,
    peopleCount: c._count.people,
    currentPriceCents: current.get(c.id) ?? null,
    prices: c.prices.map((p) => ({
      id: p.id, amountCents: p.amountCents, validFrom: formatDateOnly(p.validFrom), months: monthsOf(p.billingMonths),
    })),
  }));
}

export async function deleteCategory(tx: TenantTransaction, organizationId: string, id: string, userId: string) {
  await requireCategory(tx, organizationId, id);
  const inUse = await tx.person.count({ where: { organizationId, categoryId: id, status: { not: 'INACTIVE' } } });
  if (inUse > 0) throw conflict(`La categoría tiene ${inUse} socios: cambialos de categoría antes de darla de baja`);
  await tx.category.update({ where: { organizationId_id: { organizationId, id } }, data: { deletedAt: new Date() } });
  await audit(tx, organizationId, { userId, entity: 'category', entityId: id, action: 'delete' });
}

/** Socios sin baja a los que les falta el DNI (cargados antes de que fuera obligatorio). */
/**
 * Socios vigentes cuyo DNI es el mismo una vez normalizado (quedaron así de antes: la migración no fusiona ni borra).
 * Los resuelve una persona corrigiendo o dando de baja.
 */
export async function listDniConflicts(tx: TenantTransaction, organizationId: string) {
  const people = await tx.person.findMany({
    where: { organizationId, dni: { not: null }, status: { not: 'INACTIVE' } },
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
    select: { id: true, firstName: true, lastName: true, dni: true, status: true, accountId: true, account: { select: { name: true } } },
  });
  const byDni = new Map<string, typeof people>();
  for (const p of people) {
    const key = normalizeDni(p.dni) ?? p.dni!;
    byDni.set(key, [...(byDni.get(key) ?? []), p]);
  }
  const groups = [...byDni].filter(([, list]) => list.length > 1).map(([dni, list]) => ({
    dni, people: list.map(({ account, ...p }) => ({ ...p, accountName: account.name })),
  }));
  return { total: groups.length, groups };
}

export async function listPeopleMissingDni(tx: TenantTransaction, organizationId: string) {
  const people = await tx.person.findMany({
    where: { organizationId, dni: null, status: { not: 'INACTIVE' } },
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
    select: {
      id: true, firstName: true, lastName: true, status: true, accountId: true,
      account: { select: { name: true } }, category: { select: { name: true } },
    },
  });
  return {
    total: people.length,
    people: people.map(({ account, category, ...p }) => ({ ...p, accountName: account.name, categoryName: category.name })),
  };
}
