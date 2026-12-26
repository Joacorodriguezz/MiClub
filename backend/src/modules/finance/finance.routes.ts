import { type Request, type Response, Router } from 'express';
import type { BillingPeriod } from '@prisma/client';
import { badRequest } from '../../shared/errors/http-error';
import { asyncHandler } from '../../shared/http/async-handler';
import type { SessionAuth } from '../../shared/types/session-auth';
import { requireRole } from '../auth/requireRole';
import { tenantGuard } from '../auth/tenant-guard';
import { currentUserId, getTenant } from '../../shared/http/tenant-context';
import { formatDateOnly, parseDateOnly } from '../../shared/utils/dates';
import { centsToNumber, parseAmountCents } from '../../shared/utils/money';
import { parseUuid } from '../../shared/validation/ids';
import {
  type ChargeToIssue,
  createBillingPeriod,
  defaultChargeConcept,
  findBillingPeriodSummary,
  issueBillingPeriod,
  listBillingPeriods,
  PERIOD_YEAR_MAX,
  PERIOD_YEAR_MIN,
} from './billing-periods.service';
import { type AccountStatement, getAccountStatement } from './ledger.service';

const MAX_CHARGES_PER_ISSUE = 5000;
const MAX_CONCEPT_LENGTH = 200;
/**
 * La emisión escribe muchos cargos y aplicaciones en una sola transacción. Con
 * el timeout por defecto de Prisma (5 s) un club grande podría cortarse a mitad
 * de camino. Solo esta operación tiene timeout propio.
 */
export const ISSUE_TRANSACTION_TIMEOUT_MS = 30_000;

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

export function serializeStatement(s: AccountStatement) {
  return {
    accountId: s.accountId,
    currency: s.currency,
    status: s.status,
    totals: Object.fromEntries(
      Object.entries(s.totals).map(([key, value]) => [key, centsToNumber(value)]),
    ),
    charges: s.charges.map((c) => ({
      ...c,
      amountCents: centsToNumber(c.amountCents),
      paidCents: centsToNumber(c.paidCents),
      outstandingCents: centsToNumber(c.outstandingCents),
    })),
    payments: s.payments.map((p) => ({
      ...p,
      amountCents: centsToNumber(p.amountCents),
      appliedCents: centsToNumber(p.appliedCents),
      paidAt: p.paidAt.toISOString(),
    })),
  };
}

/**
 * Rutas de cobranza. Todas pasan por el middleware de auth (`tenantGuard`) y
 * corren dentro de `withTenant`, así que RLS aplica en cada query.
 */
export function createFinanceRouter(auth?: SessionAuth): Router {
  const router = Router();
  const requireTenant = tenantGuard(auth);
  // Punto de extensión: hoy OWNER y ADMIN pasan. OWNER asigna permisos a roles
  // administrativos (tesorero, cobrador); el modelo granular va en un PR aparte.
  const requireCobranza = requireRole('OWNER', 'ADMIN');

  router.get(
    '/billing-periods',
    requireTenant,
    requireCobranza,
    asyncHandler(async (req: Request, res: Response) => {
      const { organizationId, run } = getTenant(req);
      const periods = await run((tx) => listBillingPeriods(tx, organizationId));
      res.json({ billingPeriods: periods.map(serializeBillingPeriod) });
    }),
  );

  router.post(
    '/billing-periods',
    requireTenant,
    requireCobranza,
    asyncHandler(async (req: Request, res: Response) => {
      const { organizationId, run } = getTenant(req);
      const input = parsePeriodInput(body(req));
      const period = await run((tx) =>
        createBillingPeriod(tx, organizationId, input),
      );
      res.status(201).json(serializeBillingPeriod(period));
    }),
  );

  router.post(
    '/billing-periods/:periodId/issue',
    requireTenant,
    requireCobranza,
    asyncHandler(async (req: Request, res: Response) => {
      const { organizationId, authUserId, run } = getTenant(req);
      const periodId = parseUuid(req.params.periodId, 'periodId');
      const result = await run(
        async (tx) => {
          const userId = await currentUserId(tx, authUserId);
          const period = await findBillingPeriodSummary(tx, organizationId, periodId);
          const items = parseChargesToIssue(body(req).charges, period);
          return issueBillingPeriod(tx, organizationId, periodId, items, userId);
        },
        { timeoutMs: ISSUE_TRANSACTION_TIMEOUT_MS },
      );
      res.json({
        billingPeriod: serializeBillingPeriod(result.period),
        createdCount: result.createdCount,
        skippedCount: result.skippedCount,
        allocatedCount: result.allocatedCount,
      });
    }),
  );

  router.get(
    '/accounts/:accountId/statement',
    requireTenant,
    requireCobranza,
    asyncHandler(async (req: Request, res: Response) => {
      const { organizationId, run } = getTenant(req);
      const accountId = parseUuid(req.params.accountId, 'accountId');
      const statement = await run((tx) =>
        getAccountStatement(tx, organizationId, accountId),
      );
      res.json(serializeStatement(statement));
    }),
  );

  return router;
}
