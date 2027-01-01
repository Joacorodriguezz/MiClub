import { Router } from 'express';
import { z } from 'zod';
import { badRequest, notFound } from '../../shared/errors/http-error';
import { tenantRoute } from '../../shared/http/routes';
import { formatDateOnly } from '../../shared/utils/dates';
import { normalizeDni, toCsv } from '../../shared/utils/text';
import { cents, optionalDate, optionalEmail, optionalText, parseWith, text, uuid } from '../../shared/validation/body';
import { parseUuid } from '../../shared/validation/ids';
import type { SessionAuth } from '../../shared/types/session-auth';
import { accountsSharingName, listBalances } from '../finance/balances.service';
import { cardDetails } from '../memberships/card-status';
import type { Person } from '@prisma/client';
import { type DirectoryRow, listDirectory, listSportsInUse } from './directory.service';
import {
  addPerson, createAccount, createCategory, deleteCategory, listCategories, listDniConflicts, listPeopleMissingDni, requireAccount, setPrice,
  updateAccount, updatePerson,
} from './people.service';

const dni = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
  z.string().transform((value, ctx) => {
    const normalized = normalizeDni(value);
    if (!normalized) ctx.addIssue({ code: 'custom', message: 'no es un DNI o documento válido' });
    return normalized;
  }).nullish(),
);
const person = z.object({
  firstName: text(100),
  lastName: text(100),
  categoryId: uuid,
  dni,
  birthDate: optionalDate,
  joinedOn: optionalDate,
});
const account = z.object({
  name: optionalText(200),
  phone: optionalText(50),
  email: optionalEmail,
  people: z.array(person).min(1, 'la cuenta necesita al menos un socio').max(20),
});
const accountChanges = z.object({ name: text(200).optional(), phone: optionalText(50), email: optionalEmail });
const personChanges = person.partial().extend({
  phone: optionalText(50), email: optionalEmail,
  emergencyName: optionalText(120), emergencyRelation: optionalText(80), emergencyPhone: optionalText(50),
  status: z.enum(['ACTIVE', 'SUSPENDED', 'INACTIVE']).optional(),
  accountId: uuid.optional(),
}).refine((v) => (v.emergencyName === undefined && v.emergencyPhone === undefined)
  || Boolean(v.emergencyName) === Boolean(v.emergencyPhone), {
  message: 'El nombre y el teléfono del contacto de emergencia van juntos', path: ['emergencyPhone'],
}).refine((v) => !v.emergencyRelation || Boolean(v.emergencyName && v.emergencyPhone), {
  message: 'El vínculo requiere un contacto de emergencia', path: ['emergencyRelation'],
});
const category = z.object({ name: text(80), amountCents: cents(0), validFrom: optionalDate });
const price = z.object({ amountCents: cents(0), validFrom: optionalDate });
const filters = z.object({
  search: z.string().max(100).optional(),
  status: z.enum(['IN_ARREARS', 'UP_TO_DATE', 'WITH_DEBT']).optional(),
  categoryId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const flag = z.enum(['true', 'false']).transform((v) => v === 'true');
const directory = filters.extend({
  memberStatus: z.enum(['ACTIVE', 'SUSPENDED', 'INACTIVE']).optional(),
  disciplineId: uuid.optional(),
  withoutDiscipline: flag.optional(),
  leagueId: uuid.optional(),
  category: z.string().trim().min(1).max(80).optional(),
  uncategorized: flag.optional(),
});

/** Sin «Ver deudas y pagos» no viaja ningún importe ni nada que diga si debe. */
const withoutMoney = (p: DirectoryRow) => ({
  ...p, debtCents: null, overdueCents: null, monthsOwed: null, oldestDueDate: null, accountLevelCents: null, accountDebtCents: null, unassignedDebtCents: null,
});

/** El código del carnet dice si la persona está al día: sale solo de la ficha, y con «Ver deudas y pagos». */
const withoutCard = ({ cardCode: _cardCode, emergencyName: _emergencyName, emergencyRelation: _emergencyRelation, emergencyPhone: _emergencyPhone, ...person }: Person) => person;

const MEMBER_STATUS: Record<string, string> = { ACTIVE: 'Activo', SUSPENDED: 'Suspendido', INACTIVE: 'Baja' };

const pesos = (value: bigint) => (Number(value) / 100).toFixed(2).replace('.', ',');

/** Padrón: cuentas, socios, categorías y precios. */
export function createPeopleRouter(auth?: SessionAuth): Router {
  const router = Router();

  router.get(
    '/accounts',
    tenantRoute(auth, 'members.view', async ({ req, organizationId, run, can, need }) => {
      const filter = parseWith(filters, req.query);
      // «Ver padrón» no incluye la plata: sin «Ver deudas y pagos» la lista no trae montos ni filtra por deuda.
      const money = await can('finance.view');
      if (!money && filter.status) await need('finance.view');
      const result = await run(async (tx) => {
        const { total, accounts } = await listBalances(tx, organizationId, filter);
        const shared = await accountsSharingName(tx, organizationId, accounts.map((a) => a.id));
        return { total, accounts: accounts.map((a) => ({ ...a, sharedName: shared.has(a.id) })) };
      });
      if (money) return result;
      return {
        total: result.total,
        accounts: result.accounts.map((a) => ({ ...a, debtCents: null, overdueCents: null, creditCents: null, oldestDueDate: null })),
      };
    }),
  );

  router.get(
    '/accounts/export.csv',
    tenantRoute(auth, 'finance.view', async ({ req, res, organizationId, run }) => {
      const { search, status, categoryId } = parseWith(filters, req.query);
      const { accounts } = await run((tx) => listBalances(tx, organizationId, { search, status, categoryId }));
      res
        .type('text/csv; charset=utf-8')
        .attachment('cuentas.csv')
        .send(
          toCsv([
            ['Cuenta', 'Teléfono', 'Email', 'Socios', 'Deuda', 'Vencido', 'Saldo a favor', 'Vencimiento más antiguo'],
            ...accounts.map((a) => [
              a.name, a.phone, a.email, a.peopleCount, pesos(a.debtCents), pesos(a.overdueCents),
              pesos(a.creditCents), a.oldestDueDate,
            ]),
          ]),
        );
    }),
  );

  router.post(
    '/accounts',
    tenantRoute(
      auth, 'members.edit',
      ({ req, organizationId, run, userId }) => {
        const input = parseWith(account, req.body);
        return run(async (tx) => createAccount(tx, organizationId, input, await userId(tx)));
      },
      { status: 201 },
    ),
  );

  router.get(
    '/accounts/:id',
    tenantRoute(auth, 'members.view', ({ req, organizationId, run }) => {
      const id = parseUuid(req.params.id, 'id');
      return run(async (tx) => {
        const { name, phone, email } = await requireAccount(tx, organizationId, id);
        const people = await tx.person.findMany({
          where: { organizationId, accountId: id },
          orderBy: [{ status: 'asc' }, { lastName: 'asc' }, { firstName: 'asc' }],
          include: { category: { select: { name: true } } },
        });
        return {
          id, name, phone, email,
          people: people.map((p) => ({
            id: p.id, firstName: p.firstName, lastName: p.lastName, dni: p.dni, missingDni: p.dni === null && p.status !== 'INACTIVE', status: p.status,
            categoryId: p.categoryId, categoryName: p.category.name,
            birthDate: p.birthDate && formatDateOnly(p.birthDate),
            joinedOn: formatDateOnly(p.joinedOn), leftOn: p.leftOn && formatDateOnly(p.leftOn),
          })),
        };
      });
    }),
  );

  router.patch(
    '/accounts/:id',
    tenantRoute(auth, 'members.edit', ({ req, organizationId, run, userId }) => {
      const id = parseUuid(req.params.id, 'id');
      const changes = parseWith(accountChanges, req.body);
      return run(async (tx) => updateAccount(tx, organizationId, id, changes, await userId(tx)));
    }),
  );

  router.post(
    '/accounts/:id/people',
    tenantRoute(
      auth, 'members.edit',
      ({ req, organizationId, run, userId }) => {
        const id = parseUuid(req.params.id, 'id');
        const input = parseWith(person, req.body);
        return run(async (tx) => withoutCard(await addPerson(tx, organizationId, id, input, await userId(tx))));
      },
      { status: 201 },
    ),
  );

  router.get(
    '/people',
    tenantRoute(auth, 'members.view', async ({ req, organizationId, run, can, need }) => {
      const filter = parseWith(directory, req.query);
      const money = await can('finance.view');
      if (!money && filter.status) await need('finance.view');
      const { total, people } = await run((tx) => listDirectory(tx, organizationId, filter));
      return { total, people: money ? people : people.map(withoutMoney) };
    }),
  );

  router.get('/people/sports', tenantRoute(auth, 'members.view', ({ organizationId, run }) => run((tx) => listSportsInUse(tx, organizationId))));

  router.get(
    '/people/export.csv',
    tenantRoute(auth, 'members.view', async ({ req, res, organizationId, run, can, need }) => {
      const filter = parseWith(directory.omit({ limit: true, offset: true }), req.query);
      const money = await can('finance.view');
      if (!money && filter.status) await need('finance.view');
      const { people } = await run((tx) => listDirectory(tx, organizationId, filter));
      res.type('text/csv; charset=utf-8').attachment('socios.csv').send(toCsv([
        ['Apellido', 'Nombre', 'DNI', 'Nacimiento', 'Tipo de socio', 'Disciplinas', 'Situación', 'Socio desde', 'Teléfono', 'Email',
          ...(money ? ['Deuda', 'Vencido', 'Meses que debe'] : [])],
        ...people.map((p) => [
          p.lastName, p.firstName, p.dni, p.birthDate, p.categoryName,
          p.sports.map((s) => [s.disciplineName, s.category].filter(Boolean).join(' ')).join(', '),
          MEMBER_STATUS[p.status]!, p.joinedOn, p.phone, p.email,
          ...(money ? [pesos(p.debtCents), pesos(p.overdueCents), p.monthsOwed] : []),
        ]),
      ]));
    }),
  );

  router.get(
    '/people/dni-conflicts',
    tenantRoute(auth, 'members.view', ({ organizationId, run }) => run((tx) => listDniConflicts(tx, organizationId))),
  );

  router.get(
    '/people/missing-dni',
    tenantRoute(auth, 'members.view', ({ organizationId, run }) => run((tx) => listPeopleMissingDni(tx, organizationId))),
  );

  router.get(
    '/people/:id',
    tenantRoute(auth, 'members.view', async ({ req, organizationId, run, can }) => {
      const id = parseUuid(req.params.id, 'id');
      const money = await can('finance.view');
      return run(async (tx) => {
        const [row] = (await listDirectory(tx, organizationId, { personId: id })).people;
        const person = row && await tx.person.findFirst({
          where: { organizationId, id }, select: { categoryId: true, leftOn: true, cardCode: true, phone: true, email: true,
            emergencyName: true, emergencyRelation: true, emergencyPhone: true, account: { select: { name: true } } },
        });
        if (!person) throw notFound('Socio inexistente');
        const others = await tx.person.findMany({
          where: { organizationId, accountId: row.accountId, id: { not: id } },
          orderBy: [{ status: 'asc' }, { birthDate: 'asc' }, { firstName: 'asc' }],
          select: { id: true, firstName: true, lastName: true, status: true },
        });
        const card = async () => {
          const { cardValidWithDebt } = await tx.organization.findFirstOrThrow({ where: { id: organizationId }, select: { cardValidWithDebt: true } });
          return { code: person.cardCode, valid: (await cardDetails(tx, organizationId, [id])).get(id)!.upToDate || cardValidWithDebt };
        };
        return {
          ...(money ? row : withoutMoney(row)),
          categoryId: person.categoryId, leftOn: person.leftOn && formatDateOnly(person.leftOn), accountName: person.account.name,
          ownPhone: person.phone, ownEmail: person.email,
          emergencyName: person.emergencyName, emergencyRelation: person.emergencyRelation, emergencyPhone: person.emergencyPhone,
          /** Las otras personas de su cuenta. Vacío para quien está solo, que es lo común. */
          sharesWith: others,
          /** Null sin «Ver deudas y pagos»: el código, leído, dice si está al día. */
          card: money ? await card() : null,
        };
      });
    }),
  );

  router.patch(
    '/people/:id',
    tenantRoute(auth, 'members.edit', ({ req, organizationId, run, userId }) => {
      const id = parseUuid(req.params.id, 'id');
      const changes = parseWith(personChanges, req.body);
      if (Object.keys(changes).length === 0) throw badRequest('No hay cambios');
      return run(async (tx) => withoutCard(await updatePerson(tx, organizationId, id, changes, await userId(tx))));
    }),
  );

  router.get(
    '/categories',
    tenantRoute(auth, 'members.view', async ({ organizationId, run }) => ({
      categories: await run((tx) => listCategories(tx, organizationId)),
    })),
  );

  router.post(
    '/categories',
    tenantRoute(
      auth, 'pricing.manage',
      ({ req, organizationId, run, userId }) => {
        const input = parseWith(category, req.body);
        return run(async (tx) => createCategory(tx, organizationId, input, await userId(tx)));
      },
      { status: 201 },
    ),
  );

  router.post(
    '/categories/:id/prices',
    tenantRoute(
      auth, 'pricing.manage',
      ({ req, organizationId, run, userId }) => {
        const id = parseUuid(req.params.id, 'id');
        const input = parseWith(price, req.body);
        return run(async (tx) =>
          setPrice(tx, organizationId, id, input.amountCents, input.validFrom ?? null, await userId(tx)),
        );
      },
      { status: 201 },
    ),
  );

  router.delete(
    '/categories/:id',
    tenantRoute(auth, 'pricing.manage', ({ req, organizationId, run, userId }) => {
      const id = parseUuid(req.params.id, 'id');
      return run(async (tx) => deleteCategory(tx, organizationId, id, await userId(tx)));
    }),
  );

  return router;
}

