import { Router } from 'express';
import { z } from 'zod';
import { tenantRoute } from '../../shared/http/routes';
import { cents, optionalDate, parseWith, text, uuid } from '../../shared/validation/body';
import { parseUuid } from '../../shared/validation/ids';
import type { SessionAuth } from '../../shared/types/session-auth';
import { disciplineSummary, listDebtors } from './debtors.service';
import {
  getDiscountConfig, grantScholarship, listDisciplinePrices, revokeScholarship, setDisciplinePrice, setStackDiscounts,
  upsertDiscountRule,
} from './pricing.service';

const months = z.array(z.number().int().min(1).max(12)).min(1).max(12);
const disciplinePrice = z.object({
  categoryId: uuid, amountCents: cents(0), validFrom: optionalDate, months: months.nullish(),
});
const rule = z.object({
  valueType: z.enum(['PERCENT', 'FIXED']),
  percentBp: z.number().int().min(1).max(10000).nullish(),
  fixedCents: cents().nullish(),
  siblingScope: z.enum(['FAMILY', 'SAME_DISCIPLINE']).nullish(),
  active: z.boolean().optional(),
});
const scholarship = z.object({
  disciplineId: uuid.nullish(),
  valueType: z.enum(['PERCENT', 'FIXED']),
  percentBp: z.number().int().min(1).max(10000).nullish(),
  fixedCents: cents().nullish(),
  validFrom: optionalDate,
  validTo: optionalDate,
  reason: text(1000),
});
const debtors = z.object({
  disciplineId: uuid.optional(),
  leagueId: uuid.optional(),
  category: z.string().trim().min(1).max(80).optional(),
  birthYear: z.coerce.number().int().min(1900).max(2100).optional(),
  seasonId: uuid.optional(),
  minMonthsOwed: z.coerce.number().int().min(1).max(120).optional(),
  search: z.string().max(100).optional(),
  sort: z.enum(['debt', 'months', 'name', 'oldest']).optional(),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

/** Precios por disciplina, descuentos y becas, consulta de deudores y resumen por disciplina. */
export function createDisciplineBillingRouter(auth?: SessionAuth): Router {
  const router = Router();

  router.get('/disciplines/:id/prices', tenantRoute(auth, ['finance.view', 'pricing.manage'], async ({ req, organizationId, run }) => {
    const id = parseUuid(req.params.id, 'id');
    return { categories: await run((tx) => listDisciplinePrices(tx, organizationId, id)) };
  }));

  // Un cambio de precio es una fila nueva con su vigencia y sus meses de cobro.
  router.post('/disciplines/:id/prices', tenantRoute(auth, 'pricing.manage', ({ req, organizationId, run, userId }) => {
    const disciplineId = parseUuid(req.params.id, 'id');
    const input = parseWith(disciplinePrice, req.body);
    return run(async (tx) => {
      const price = await setDisciplinePrice(tx, organizationId, { ...input, disciplineId, months: input.months ?? null }, await userId(tx));
      return { id: price.id };
    });
  }, { status: 201 }));

  router.get('/discounts', tenantRoute(auth, ['finance.view', 'pricing.manage'], ({ organizationId, run }) => run((tx) => getDiscountConfig(tx, organizationId))));

  router.put('/discounts/rules/:kind', tenantRoute(auth, 'pricing.manage', ({ req, organizationId, run, userId }) => {
    const { kind } = parseWith(
      z.object({ kind: z.enum(['MULTI_DISCIPLINE', 'SIBLING'], 'tiene que ser multi-discipline o sibling') }),
      { kind: req.params.kind?.toUpperCase().replace(/-/g, '_') },
    );
    const input = parseWith(rule, req.body);
    return run(async (tx) => upsertDiscountRule(tx, organizationId, kind, input, await userId(tx)));
  }));

  router.put('/discounts/settings', tenantRoute(auth, 'pricing.manage', ({ req, organizationId, run, userId }) => {
    const { stackDiscounts } = parseWith(z.object({ stackDiscounts: z.boolean() }), req.body);
    return run(async (tx) => setStackDiscounts(tx, organizationId, stackDiscounts, await userId(tx)));
  }));

  router.post('/people/:id/scholarships', tenantRoute(auth, 'discounts.manage', ({ req, organizationId, run, userId }) => {
    const id = parseUuid(req.params.id, 'id');
    const input = parseWith(scholarship, req.body);
    return run(async (tx) => grantScholarship(tx, organizationId, id, input, await userId(tx)));
  }, { status: 201 }));

  router.post('/scholarships/:id/revoke', tenantRoute(auth, 'discounts.manage', ({ req, organizationId, run, userId }) => {
    const id = parseUuid(req.params.id, 'id');
    return run(async (tx) => revokeScholarship(tx, organizationId, id, await userId(tx)));
  }));

  router.get('/debtors', tenantRoute(auth, 'finance.view', ({ req, organizationId, run }) => {
    const filter = parseWith(debtors, req.query);
    return run((tx) => listDebtors(tx, organizationId, filter));
  }));

  router.get('/disciplines-summary', tenantRoute(auth, 'finance.view', ({ req, organizationId, run }) => {
    const { seasonId } = parseWith(z.object({ seasonId: uuid.optional() }), req.query);
    return run((tx) => disciplineSummary(tx, organizationId, { seasonId }));
  }));

  return router;
}
