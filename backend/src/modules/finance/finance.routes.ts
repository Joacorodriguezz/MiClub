import { type Request, Router } from 'express';
import type { BillingPeriod } from '@prisma/client';
import { z } from 'zod';
import { badRequest, conflict } from '../../shared/errors/http-error';
import { tenantRoute } from '../../shared/http/routes';
import { formatDateOnly, parseDateOnly } from '../../shared/utils/dates';
import { parseAmountCents } from '../../shared/utils/money';
import { cents, dateOnly, parseWith, text } from '../../shared/validation/body';
import { parseUuid } from '../../shared/validation/ids';
import { audit } from '../audit/audit.service';
import type { SessionAuth } from '../../shared/types/session-auth';
import { getDashboard } from './balances.service';
import {
  type ChargeToIssue,
  createBillingPeriod,
  defaultChargeConcept,
  issueBillingPeriod,
  listBillingPeriods,
  PERIOD_YEAR_MAX,
  PERIOD_YEAR_MIN,
} from './billing-periods.service';
import { adjustCharge, createCharge, previewFees } from './fees.service';
import { getAccountStatement } from './ledger.service';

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

const MAX_CHARGES_PER_ISSUE = 5000;
const MAX_CONCEPT_LENGTH = 200;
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
    throw badRequest(`year tiene que ser un año entre ${PERIOD_YEAR_MIN} y ${PERIOD_YEAR_MAX}`);
  }
  if (typeof month !== 'number' || !Number.isInteger(month) || month < 1 || month > 12) {
    throw badRequest('month tiene que ser un número de mes entre 1 y 12');
  }
  const dueDate = parseDateOnly(raw.dueDate, 'dueDate');
  const periodMonth = `${year}-${String(month).padStart(2, '0')}`;
  if (!formatDateOnly(dueDate).startsWith(`${periodMonth}-`)) {
    throw badRequest(`dueDate tiene que caer en el mes del período (${periodMonth})`);
  }
  return { year, month, dueDate };
}

/**
 * Valida una lista de cuotas explícitas (`accountId`, `amountCents`, `concept`).
 * La ruta de emisión ya no la usa: los montos salen del padrón, nunca del cliente
 * (`previewFees`). Se conserva con su test de contrato porque fija el límite de
 * 200 caracteres del concepto y el concepto por defecto "Cuota MM/YYYY".
 */
export function parseChargesToIssue(raw: unknown, period: { year: number; month: number } | null): ChargeToIssue[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_CHARGES_PER_ISSUE) {
    throw badRequest(`charges tiene que ser una lista de 1 a ${MAX_CHARGES_PER_ISSUE} cuotas`);
  }
  const seen = new Set<string>();
  return raw.map((item: unknown, index: number) => {
    const entry = typeof item === 'object' && item !== null ? (item as Record<string, unknown>) : {};
    const accountId = parseUuid(entry.accountId, `charges[${index}].accountId`);
    if (seen.has(accountId)) {
      throw badRequest(`La cuenta ${accountId} aparece dos veces`);
    }
    seen.add(accountId);
    if (typeof entry.concept === 'string' && entry.concept.length > MAX_CONCEPT_LENGTH) {
      throw badRequest(`charges[${index}].concept tiene que tener hasta ${MAX_CONCEPT_LENGTH} caracteres`);
    }
    const concept =
      typeof entry.concept === 'string' && entry.concept.trim() !== ''
        ? entry.concept.trim()
        : defaultChargeConcept(period);
    return {
      accountId,
      amountCents: parseAmountCents(entry.amountCents, `charges[${index}].amountCents`),
      concept,
    };
  });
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
    tenantRoute(auth, ({ organizationId, run }) => run((tx) => getDashboard(tx, organizationId))),
  );

  router.get(
    '/billing-periods',
    tenantRoute(auth, async ({ organizationId, run }) => ({
      billingPeriods: (await run((tx) => listBillingPeriods(tx, organizationId))).map(serializeBillingPeriod),
    })),
  );

  router.post(
    '/billing-periods',
    tenantRoute(
      auth,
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
    tenantRoute(auth, ({ req, organizationId, run }) => {
      const periodId = parseUuid(req.params.periodId, 'periodId');
      return run((tx) => previewFees(tx, organizationId, periodId));
    }),
  );

  // Los montos salen del padrón, nunca del cliente. `expectedTotalCents` es el total que
  // vio quien confirma: si el padrón o los precios cambiaron en el medio, no se emite.
  router.post(
    '/billing-periods/:periodId/issue',
    tenantRoute(auth, ({ req, organizationId, run, userId }) => {
      const periodId = parseUuid(req.params.periodId, 'periodId');
      const { expectedTotalCents } = parseWith(issueInput, req.body);
      return run(async (tx) => {
        // El lock va antes del cálculo: una emisión simultánea ve los cargos de la primera.
        await tx.$queryRaw`SELECT id FROM billing_periods WHERE id = ${periodId}::uuid AND organization_id = ${organizationId}::uuid FOR UPDATE`;
        const preview = await previewFees(tx, organizationId, periodId);
        if (preview.categoriesWithoutPrice.length > 0) {
          throw conflict(`Falta cargar el precio de: ${preview.categoriesWithoutPrice.join(', ')}`);
        }
        if (preview.items.length === 0) {
          if (preview.alreadyIssuedCount === 0) throw conflict('No hay socios activos con cuota para emitir');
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
    tenantRoute(auth, ({ req, organizationId, run }) => {
      const accountId = parseUuid(req.params.accountId, 'accountId');
      return run((tx) => getAccountStatement(tx, organizationId, accountId));
    }),
  );

  router.post(
    '/accounts/:accountId/charges',
    tenantRoute(
      auth,
      ({ req, organizationId, run, userId }) => {
        const accountId = parseUuid(req.params.accountId, 'accountId');
        const input = parseWith(newCharge, req.body);
        return run(async (tx) => createCharge(tx, organizationId, { accountId, ...input }, await userId(tx)));
      },
      { status: 201 },
    ),
  );

  router.post(
    '/charges/:chargeId/adjustments',
    tenantRoute(
      auth,
      ({ req, organizationId, run, userId }) => {
        const chargeId = parseUuid(req.params.chargeId, 'chargeId');
        const input = parseWith(adjustment, req.body);
        return run(async (tx) => adjustCharge(tx, organizationId, chargeId, input, await userId(tx)));
      },
      { status: 201 },
    ),
  );

  return router;
}
