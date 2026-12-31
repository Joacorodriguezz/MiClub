import { Router } from 'express';
import { z } from 'zod';
import { badRequest } from '../../shared/errors/http-error';
import { tenantRoute } from '../../shared/http/routes';
import { formatDateOnly } from '../../shared/utils/dates';
import { normalizeDni, toCsv } from '../../shared/utils/text';
import { cents, optionalDate, optionalEmail, optionalText, parseWith, text, uuid } from '../../shared/validation/body';
import { parseUuid } from '../../shared/validation/ids';
import type { SessionAuth } from '../../shared/types/session-auth';
import { accountsSharingName, listBalances } from '../finance/balances.service';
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
  status: z.enum(['ACTIVE', 'SUSPENDED', 'INACTIVE']).optional(),
  accountId: uuid.optional(),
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
        return run(async (tx) => addPerson(tx, organizationId, id, input, await userId(tx)));
      },
      { status: 201 },
    ),
  );

  router.get(
    '/people/dni-conflicts',
    tenantRoute(auth, 'members.view', ({ organizationId, run }) => run((tx) => listDniConflicts(tx, organizationId))),
  );

  router.get(
    '/people/missing-dni',
    tenantRoute(auth, 'members.view', ({ organizationId, run }) => run((tx) => listPeopleMissingDni(tx, organizationId))),
  );

  router.patch(
    '/people/:id',
    tenantRoute(auth, 'members.edit', ({ req, organizationId, run, userId }) => {
      const id = parseUuid(req.params.id, 'id');
      const changes = parseWith(personChanges, req.body);
      if (Object.keys(changes).length === 0) throw badRequest('No hay cambios');
      return run(async (tx) => updatePerson(tx, organizationId, id, changes, await userId(tx)));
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

