import { type Request, Router } from 'express';
import type { BillingPeriod } from '@prisma/client';
import { z } from 'zod';
import { badRequest, conflict } from '../../shared/errors/http-error';
import { tenantRoute } from '../../shared/http/routes';
import { formatDateOnly, parseDateOnly } from '../../shared/utils/dates';
import { cents, dateOnly, parseWith, text } from '../../shared/validation/body';
import { parseUuid } from '../../shared/validation/ids';
import { audit } from '../audit/audit.service';
import type { SessionAuth } from '../../shared/types/session-auth';
import { getDashboard } from './balances.service';
import {
  createBillingPeriod,
  issueBillingPeriod,
  listBillingPeriods,
  periodTotals,
  PERIOD_YEAR_MAX,
  PERIOD_YEAR_MIN,
} from './billing-periods.service';
import { autoIssueStatus } from './auto-issue.service';
import { getCollectionRules, pendingAdvancePrices, updateCollectionRules } from './collection-rules.service';
import { billingModeOf, issueDisciplineFees, planDisciplineFees } from './discipline-billing.service';
import { adjustCharge, createCharge, previewFees } from './fees.service';
import { listIncompletePeriods } from './incomplete-periods';
import { keepLateFee, listLateFeesToReview } from './late-fee-review';
import { getAccountStatement } from './ledger.service';

const collectionRules = z.object({
  lateFee: z.object({
    enabled: z.boolean(),
    type: z.enum(['FIXED', 'PERCENT']).nullish(),
    fixedCents: cents().nullish(),
    percentBp: z.number().int().min(1).max(10000).nullish(),
    daysAfterDue: z.number().int().min(1).max(365).nullish(),
  }).optional(),
  joinProration: z.enum(['FULL_MONTH', 'PRORATED', 'NEXT_MONTH']).optional(),
  freezeAdvancePrice: z.boolean().optional(),
  autoIssue: z.object({ enabled: z.boolean(), day: z.number().int().min(1).max(28) }).optional(),
  transfersEnabled: z.boolean().optional(),
}).refine((v) => Object.values(v).some((x) => x !== undefined),
  'No hay nada para cambiar');
const issueInput = z.object({ expectedTotalCents: cents(0) });
const newCharge = z.object({
  type: z.enum(['REGISTRATION', 'EXTRAORDINARY']),
  concept: text(200),
  amountCents: cents(),
  dueDate: dateOnly,
});
const adjustment = z.object({
  type: z.enum(['VOID', 'DISCOUNT']),
  amountCents: cents().optional(),
  reason: text(1000),
});
const keepLateFeeBody = z.object({ reason: text(1000).optional() });

/**
 * La emisión escribe muchos cargos y aplicaciones en una sola transacción. Con
 * el timeout por defecto de Prisma (5 s) un club grande se cortaría a mitad de
 * camino. Solo las operaciones masivas (esta y la confirmación de una importación)
 * tienen timeout propio; el resto usa el valor por defecto.
 */
export const ISSUE_TRANSACTION_TIMEOUT_MS = 60_000;

function body(req: Request): Record<string, unknown> {
  return typeof req.body === 'object' && req.body !== null ? req.body : {};
}

export function parsePeriodInput(raw: Record<string, unknown>) {
  const { year, month } = raw;
  if (typeof year !== 'number' || !Number.isInteger(year) || year < PERIOD_YEAR_MIN || year > PERIOD_YEAR_MAX) {
    throw badRequest(`Año: tiene que estar entre ${PERIOD_YEAR_MIN} y ${PERIOD_YEAR_MAX}`);
  }
  if (typeof month !== 'number' || !Number.isInteger(month) || month < 1 || month > 12) {
    throw badRequest('Mes: tiene que estar entre 1 y 12');
  }
  const dueDate = parseDateOnly(raw.dueDate, 'dueDate');
  const periodMonth = `${year}-${String(month).padStart(2, '0')}`;
  if (!formatDateOnly(dueDate).startsWith(`${periodMonth}-`)) {
    throw badRequest(`Vencimiento: tiene que caer en ${periodMonth.split('-').reverse().join('/')}`);
  }
  return { year, month, dueDate };
}

export function serializeBillingPeriod(p: BillingPeriod) {
  return {
    id: p.id,
    year: p.year,
    month: p.month,
    dueDate: formatDateOnly(p.dueDate),
    status: p.status,
    issuedAt: p.issuedAt?.toISOString() ?? null,
  };
}

/**
 * Rutas de cobranza. Todas pasan por el middleware de auth (`tenantGuard`) y
 * corren dentro de `withTenant`, así que RLS aplica en cada query.
 */
export function createFinanceRouter(auth?: SessionAuth): Router {
  const router = Router();

  router.get(
    '/dashboard',
    tenantRoute(auth, 'finance.view', ({ organizationId, run }) => run((tx) => getDashboard(tx, organizationId))),
  );

  router.get(
    '/collection-rules',
    tenantRoute(auth, ['finance.view', 'pricing.manage'], ({ organizationId, run }) =>
      run(async (tx) => ({ ...await getCollectionRules(tx, organizationId), pendingAdvances: await pendingAdvancePrices(tx, organizationId) }))),
  );

  router.put(
    '/collection-rules',
    tenantRoute(auth, 'pricing.manage', ({ req, organizationId, run, userId }) => {
      const input = parseWith(collectionRules, req.body);
      return run(async (tx) => ({
        ...await updateCollectionRules(tx, organizationId, input, await userId(tx)),
        // Cambiar la regla no toca lo ya pagado: se informa a cuántos adelantos no alcanza.
        pendingAdvances: await pendingAdvancePrices(tx, organizationId),
      }));
    }),
  );

  router.get(
    '/billing-periods',
    tenantRoute(auth, 'finance.view', ({ organizationId, run }) => run(async (tx) => {
      const totals = await periodTotals(tx, organizationId);
      const none = { feeCount: 0, issuedCents: 0n, collectedCents: 0n, outstandingCents: 0n };
      return {
        billingPeriods: (await listBillingPeriods(tx, organizationId)).map((p) => ({ ...serializeBillingPeriod(p), ...(totals.get(p.id) ?? none) })),
      };
    })),
  );

  // Meses ya emitidos en los que falta emitir alguna cuota (alguien se sumó después). Va aparte de la lista porque
  // recalcula cada mes desde el padrón: la lista se ve enseguida y esto llega un momento después.
  router.get(
    '/billing-periods/auto',
    tenantRoute(auth, 'finance.view', ({ organizationId, run }) =>
      run((tx) => autoIssueStatus(tx, organizationId), { timeoutMs: ISSUE_TRANSACTION_TIMEOUT_MS })),
  );

  router.get(
    '/billing-periods/incomplete',
    tenantRoute(auth, 'billing.issue', ({ organizationId, run }) => run(async (tx) => ({
      incomplete: await listIncompletePeriods(tx, organizationId),
    }), { timeoutMs: ISSUE_TRANSACTION_TIMEOUT_MS })),
  );

  router.post(
    '/billing-periods',
    tenantRoute(
      auth, 'billing.issue',
      ({ req, organizationId, run, userId }) => {
        const input = parsePeriodInput(body(req));
        return run(async (tx) => {
          const period = await createBillingPeriod(tx, organizationId, input);
          await audit(tx, organizationId, {
            userId: await userId(tx), entity: 'billing_period', entityId: period.id, action: 'create', after: period,
          });
          return serializeBillingPeriod(period);
        });
      },
      { status: 201 },
    ),
  );

  // Resumen de impacto antes de emitir.
  router.get(
    '/billing-periods/:periodId/preview',
    tenantRoute(auth, 'billing.issue', ({ req, organizationId, run }) => {
      const periodId = parseUuid(req.params.periodId, 'periodId');
      // Con disciplinas, la cuota sale de la cuota social y de cada inscripción, con sus descuentos. Un período ya
      // emitido sigue completándose como se emitió (ver `billingModeOf`).
      return run(async (tx) =>
        (await billingModeOf(tx, organizationId, periodId)) === 'DISCIPLINES'
          ? planDisciplineFees(tx, organizationId, periodId)
          : previewFees(tx, organizationId, periodId));
    }),
  );

  // Los montos salen del padrón, nunca del cliente. `expectedTotalCents` es el total que
  // vio quien confirma: si el padrón o los precios cambiaron en el medio, no se emite.
  router.post(
    '/billing-periods/:periodId/issue',
    tenantRoute(auth, 'billing.issue', ({ req, organizationId, run, userId }) => {
      const periodId = parseUuid(req.params.periodId, 'periodId');
      const { expectedTotalCents } = parseWith(issueInput, req.body);
      return run(async (tx) => {
        if ((await billingModeOf(tx, organizationId, periodId)) === 'DISCIPLINES') {
          const result = await issueDisciplineFees(tx, organizationId, periodId, expectedTotalCents, await userId(tx));
          return {
            billingPeriod: serializeBillingPeriod(result.period),
            createdCount: result.createdCount,
            skippedCount: result.skippedCount,
            allocatedCount: result.allocatedCount,
            discountCount: result.discountCount,
            discountCents: result.discountCents,
          };
        }
        // El lock va antes del cálculo: una emisión simultánea ve los cargos de la primera.
        await tx.$queryRaw`SELECT id FROM billing_periods WHERE id = ${periodId}::uuid AND organization_id = ${organizationId}::uuid FOR NO KEY UPDATE`;
        const preview = await previewFees(tx, organizationId, periodId);
        if (preview.categoriesWithoutPrice.length > 0) {
          throw conflict(`Falta cargar el precio de: ${preview.categoriesWithoutPrice.join(', ')}`);
        }
        if (preview.items.length === 0) {
          if (preview.alreadyIssuedCount === 0 && preview.deferredCount === 0) throw conflict('No hay socios activos con cuota para emitir');
        } else if (preview.totalCents !== expectedTotalCents) {
          throw conflict('El padrón o los precios cambiaron desde el resumen. Revisalo de nuevo antes de emitir');
        }
        const user = await userId(tx);
        const result = await issueBillingPeriod(tx, organizationId, periodId, preview.items, user);
        if (result.createdCount > 0) {
          await audit(tx, organizationId, {
            userId: user, entity: 'billing_period', entityId: periodId, action: 'issue',
            after: { createdCount: result.createdCount, totalCents: preview.totalCents },
          });
        }
        return {
          billingPeriod: serializeBillingPeriod(result.period),
          createdCount: result.createdCount,
          skippedCount: preview.alreadyIssuedCount,
          allocatedCount: result.allocatedCount,
        };
      }, { timeoutMs: ISSUE_TRANSACTION_TIMEOUT_MS });
    }),
  );

  router.get(
    '/accounts/:accountId/statement',
    tenantRoute(auth, 'finance.view', ({ req, organizationId, run }) => {
      const accountId = parseUuid(req.params.accountId, 'accountId');
      return run((tx) => getAccountStatement(tx, organizationId, accountId));
    }),
  );

  router.post(
    '/accounts/:accountId/charges',
    tenantRoute(
      auth, 'billing.issue',
      ({ req, organizationId, run, userId }) => {
        const accountId = parseUuid(req.params.accountId, 'accountId');
        const input = parseWith(newCharge, req.body);
        return run(async (tx) => createCharge(tx, organizationId, { accountId, ...input }, await userId(tx)));
      },
      { status: 201 },
    ),
  );

  router.get(
    '/late-fees/review',
    tenantRoute(auth, 'finance.view', ({ organizationId, run }) => run((tx) => listLateFeesToReview(tx, organizationId))),
  );

  // La otra decisión posible sobre un recargo a revisar: dejarlo.
  router.post(
    '/late-fees/review/:chargeId/keep',
    tenantRoute(auth, 'payments.void', ({ req, organizationId, run, userId }) => {
      const chargeId = parseUuid(req.params.chargeId, 'chargeId');
      const { reason } = parseWith(keepLateFeeBody, req.body ?? {});
      return run(async (tx) => keepLateFee(tx, organizationId, chargeId, await userId(tx), reason ?? null));
    }),
  );

  router.post(
    '/charges/:chargeId/adjustments',
    tenantRoute(
      auth, ['payments.void', 'discounts.manage'],
      async ({ req, organizationId, run, userId, need }) => {
        const chargeId = parseUuid(req.params.chargeId, 'chargeId');
        const input = parseWith(adjustment, req.body);
        // La ruta deja pasar con cualquiera de los dos; cada tipo exige el suyo (la base también lo controla).
        await need(input.type === 'VOID' ? 'payments.void' : 'discounts.manage');
        return run(async (tx) => adjustCharge(tx, organizationId, chargeId, input, await userId(tx)));
      },
      { status: 201 },
    ),
  );

  return router;
}
