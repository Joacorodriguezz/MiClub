import { Router } from 'express';
import { z } from 'zod';
import { tenantRoute } from '../../shared/http/routes';
import type { SessionAuth } from '../../shared/types/session-auth';
import { dateOnly, optionalText, parseWith, uuid } from '../../shared/validation/body';
import { parseUuid } from '../../shared/validation/ids';
import { cents } from '../../shared/validation/body';
import { getAccountCollection, recordNotice, recordPromise } from './collection.service';
import { listDebtorFamilies } from './families.service';
import { getHomeWithReview } from './home.service';
import { getAccountLibreta, getPersonLibreta, yearQuery } from './libreta.service';

const flag = z.enum(['true', 'false']).transform((v) => v === 'true');
const families = z.object({
  disciplineId: uuid.optional(),
  leagueId: uuid.optional(),
  category: z.string().trim().min(1).max(80).optional(),
  uncategorized: flag.optional(),
  withoutDiscipline: flag.optional(),
  categoryId: uuid.optional(),
  memberStatus: z.enum(['ACTIVE', 'SUSPENDED', 'INACTIVE']).optional(),
  birthYear: z.coerce.number().int().min(1900).max(2100).optional(),
  seasonId: uuid.optional(),
  minMonthsOwed: z.coerce.number().int().min(1).max(120).optional(),
  /** 0: solo debe cargos sin mes. */
  maxMonthsOwed: z.coerce.number().int().min(0).max(120).optional(),
  notice: z.enum(['noticed', 'unnoticed', 'no-phone', 'promise-overdue']).optional(),
  search: z.string().max(100).optional(),
  sort: z.enum(['debt', 'months', 'name', 'oldest']).optional(),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
});
const notice = z.object({
  channel: z.enum(['WHATSAPP', 'PHONE', 'EMAIL', 'IN_PERSON', 'OTHER']),
  note: optionalText(500),
  requestId: uuid.nullish(),
});
const promise = z.object({
  promisedOn: dateOnly,
  amountCents: cents().nullish(),
  note: optionalText(500),
  requestId: uuid.nullish(),
});

/**
 * Libreta anual, deudores por familia, avisos y promesas, e inicio del club. Ver es «Ver deudas y pagos»;
 * registrar avisos y promesas, «Avisar deudores». El teléfono de la cuenta solo viaja a quien tiene «Avisar
 * deudores» o «Ver padrón».
 */
export function createLibretaRouter(auth?: SessionAuth): Router {
  const router = Router();

  router.get('/home', tenantRoute(auth, 'finance.view', ({ organizationId, run }) => getHomeWithReview(run, organizationId)));

  router.get('/people/:personId/libreta', tenantRoute(auth, 'finance.view', ({ req, organizationId, run }) => {
    const personId = parseUuid(req.params.personId, 'personId');
    const { year } = parseWith(yearQuery, req.query);
    return run((tx) => getPersonLibreta(tx, organizationId, personId, { year }));
  }));

  router.get('/accounts/:accountId/libreta', tenantRoute(auth, 'finance.view', ({ req, organizationId, run }) => {
    const accountId = parseUuid(req.params.accountId, 'accountId');
    const { year } = parseWith(yearQuery, req.query);
    return run((tx) => getAccountLibreta(tx, organizationId, accountId, { year }));
  }));

  router.get('/debtors/families', tenantRoute(auth, 'finance.view', async ({ req, organizationId, run, can }) => {
    const filter = parseWith(families, req.query);
    const includePhone = (await can('debtors.notify')) || (await can('members.view'));
    return run((tx) => listDebtorFamilies(tx, organizationId, filter, { includePhone }));
  }));

  router.get('/accounts/:accountId/collection', tenantRoute(auth, 'finance.view', async ({ req, organizationId, run, can }) => {
    const accountId = parseUuid(req.params.accountId, 'accountId');
    const includePhone = (await can('debtors.notify')) || (await can('members.view'));
    return run((tx) => getAccountCollection(tx, organizationId, accountId, undefined, includePhone));
  }));

  router.post('/accounts/:accountId/notices', tenantRoute(auth, 'debtors.notify', ({ req, organizationId, run, userId }) => {
    const accountId = parseUuid(req.params.accountId, 'accountId');
    const input = parseWith(notice, req.body);
    return run(async (tx) => recordNotice(tx, organizationId, accountId, input, await userId(tx)));
  }, { status: 201 }));

  router.post('/accounts/:accountId/promises', tenantRoute(auth, 'debtors.notify', ({ req, organizationId, run, userId }) => {
    const accountId = parseUuid(req.params.accountId, 'accountId');
    const input = parseWith(promise, req.body);
    return run(async (tx) => recordPromise(tx, organizationId, accountId, input, await userId(tx)));
  }, { status: 201 }));

  return router;
}
