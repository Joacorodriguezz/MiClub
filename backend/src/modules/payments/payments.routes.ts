import { type Request, type Response, Router } from 'express';
import { z } from 'zod';
import { badRequest, notFound } from '../../shared/errors/http-error';
import { asyncHandler } from '../../shared/http/async-handler';
import { tenantRoute } from '../../shared/http/routes';
import type { SessionAuth } from '../../shared/types/session-auth';
import { tenantGuard } from '../auth/tenant-guard';
import { requireAccess } from '../memberships/access';
import { currentUserId, getTenant } from '../../shared/http/tenant-context';
import { centsToNumber, parseAmountCents } from '../../shared/utils/money';
import { advanceList } from '../../shared/validation/advance';
import { parseWith, text } from '../../shared/validation/body';
import { parseUuid } from '../../shared/validation/ids';
import { listAdvances } from '../finance/advances';
import { advanceOptions, listPaymentReviews, releaseAdvance, resolvePaymentReview } from '../finance/advances.service';
import { requireAccount } from '../people/people.service';
import { providerOf } from './entry';
import { receiptCredit, receiptLines } from './receipt';
import { type NewManualPayment, recordManualPayment, reverseManualPayment } from './payments.service';

const reasonBody = z.object({ reason: text(1000) });

const MANUAL_METHODS = ['CASH', 'TRANSFER', 'OTHER'] as const;
// Fecha y hora ISO 8601 con zona explícita (Z u offset), para no adivinar el día.
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

function optionalText(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > max) {
    throw badRequest(`${field} tiene que ser un texto de hasta ${max} caracteres`);
  }
  return value.trim() || null;
}

function parseManualPayment(accountId: string, raw: Record<string, unknown>): NewManualPayment {
  const method = raw.method;
  if (typeof method !== 'string' || !(MANUAL_METHODS as readonly string[]).includes(method)) {
    throw badRequest(`method tiene que ser uno de: ${MANUAL_METHODS.join(', ')}`);
  }

  let paidAt: Date | null = null;
  if (raw.paidAt !== undefined) {
    if (typeof raw.paidAt !== 'string' || !ISO_WITH_OFFSET.test(raw.paidAt)) {
      throw badRequest('paidAt tiene que ser una fecha y hora ISO 8601 con zona horaria');
    }
    paidAt = new Date(raw.paidAt);
    if (Number.isNaN(paidAt.getTime())) {
      throw badRequest('paidAt no es una fecha válida');
    }
  }

  return {
    accountId,
    amountCents: parseAmountCents(raw.amountCents),
    method: method as NewManualPayment['method'],
    paidAt,
    externalReference: optionalText(raw.externalReference, 'externalReference', 200),
    notes: optionalText(raw.notes, 'notes', 1000),
    ...(raw.chargeId ? { chargeId: parseUuid(raw.chargeId, 'chargeId') } : {}),
    ...(raw.advance === undefined ? {} : { advance: parseWith(advanceList, raw.advance) }),
    ...(raw.reviewExcess === true ? { reviewExcess: true } : {}),
  };
}

export function createPaymentsRouter(auth?: SessionAuth): Router {
  const router = Router();
  const requireTenant = tenantGuard(auth);

  router.post(
    '/accounts/:accountId/payments',
    requireTenant,
    requireAccess('payments.record'),
    asyncHandler(async (req: Request, res: Response) => {
      const { organizationId, authUserId, run } = getTenant(req);
      const accountId = parseUuid(req.params.accountId, 'accountId');
      const raw = typeof req.body === 'object' && req.body !== null ? req.body : {};
      const input = parseManualPayment(accountId, raw);
      const key = req.get('Idempotency-Key');
      if (key !== undefined) input.requestId = parseUuid(key, 'Idempotency-Key');
      if (!input.requestId && !input.externalReference) {
        throw badRequest('Un pago sin referencia requiere Idempotency-Key (UUID)');
      }

      const { payment, allocations, replayed } = await run(async (tx) =>
        recordManualPayment(tx, organizationId, input, await currentUserId(tx, authUserId)),
      );

      // Un reintento con la misma Idempotency-Key devuelve el pago ya creado.
      res.status(replayed ? 200 : 201).json({
        payment: {
          id: payment.id,
          accountId: payment.accountId,
          amountCents: centsToNumber(payment.amountCents),
          currency: payment.currency,
          method: payment.method,
          paidAt: payment.paidAt.toISOString(),
          externalReference: payment.externalReference,
        },
        allocations: allocations.map((a) => ({
          chargeId: a.chargeId,
          amountCents: centsToNumber(a.amountCents),
        })),
      });
    }),
  );

  router.post(
    '/accounts/:accountId/payments/:paymentId/reversal',
    requireTenant,
    requireAccess('payments.void'),
    asyncHandler(async (req: Request, res: Response) => {
      const { organizationId, authUserId, run } = getTenant(req);
      const accountId = parseUuid(req.params.accountId, 'accountId');
      const paymentId = parseUuid(req.params.paymentId, 'paymentId');
      const reason = optionalText(req.body?.reason, 'reason', 1000);
      if (!reason) throw badRequest('Se requiere un motivo de reversión');
      const reversal = await run(async (tx) =>
        reverseManualPayment(
          tx,
          organizationId,
          accountId,
          paymentId,
          await currentUserId(tx, authUserId),
          reason,
        ),
      );
      res.json(reversal);
    }),
  );

  // Lo que espera una decisión: dinero de más y adelantos con sobrante o sin cuota.
  router.get(
    '/payments/review',
    tenantRoute(auth, 'finance.view', ({ organizationId, run }) => run((tx) => listPaymentReviews(tx, organizationId))),
  );
  router.post(
    '/payments/:id/review/resolve',
    tenantRoute(auth, 'payments.record', ({ req, organizationId, run, userId }) => {
      const id = parseUuid(req.params.id, 'id');
      const { reason } = parseWith(reasonBody, req.body);
      return run(async (tx) => resolvePaymentReview(tx, organizationId, id, await userId(tx), reason));
    }),
  );
  router.get(
    '/accounts/:accountId/advance-options',
    tenantRoute(auth, 'finance.view', ({ req, organizationId, run }) => {
      const accountId = parseUuid(req.params.accountId, 'accountId');
      return run(async (tx) => {
        await requireAccount(tx, organizationId, accountId);
        return advanceOptions(tx, organizationId, accountId);
      });
    }),
  );
  router.post(
    '/accounts/:accountId/advances/:advanceId/release',
    tenantRoute(auth, 'payments.record', ({ req, organizationId, run, userId }) => {
      const accountId = parseUuid(req.params.accountId, 'accountId');
      const advanceId = parseUuid(req.params.advanceId, 'advanceId');
      const { reason } = parseWith(reasonBody, req.body);
      return run(async (tx) => releaseAdvance(tx, organizationId, accountId, advanceId, await userId(tx), reason));
    }),
  );

  // Constancia de pago. Es un recibo interno del club, no una factura.
  router.get(
    '/payments/:id/receipt',
    tenantRoute(auth, 'finance.view', ({ req, organizationId, run }) => {
      const id = parseUuid(req.params.id, 'id');
      return run(async (tx) => {
        const payment = await tx.payment.findFirst({
          where: { organizationId, id },
          include: {
            organization: { select: { name: true } },
            account: { select: { name: true } },
            reversal: { select: { reason: true, createdAt: true } },
            refunds: { select: { amountCents: true } },
            allocations: { orderBy: { createdAt: 'asc' }, select: { chargeId: true, amountCents: true, charge: { select: { concept: true } } } },
          },
        });
        if (!payment) throw notFound('Pago inexistente');
        const applied = receiptLines(payment.allocations);
        // Lo reservado para cuotas adelantadas no está «a favor»: tiene mes.
        const advances = await listAdvances(tx, organizationId, { paymentId: id });
        const reserved = advances.map((a) => ({ amountCents: a.heldCents }));
        const refundedCents = payment.refunds.reduce((acc, r) => acc + r.amountCents, 0n);
        const credit = receiptCredit(payment, [...applied, ...reserved, { amountCents: payment.reversal ? 0n : refundedCents }]);
        // Lo que este pago adelantado dejó sin cobrar por respetar el precio.
        const freezes = await tx.chargeAdjustment.groupBy({
          by: ['chargeId'], where: { organizationId, advance: { paymentId: id } }, _sum: { amountCents: true },
        });
        const concepts = new Map((await tx.charge.findMany({
          where: { organizationId, id: { in: freezes.map((f) => f.chargeId) } }, select: { id: true, concept: true },
        })).map((c) => [c.id, c.concept]));
        const bonuses = freezes.filter((f) => (f._sum.amountCents ?? 0n) > 0n).map((f) => ({
          chargeId: f.chargeId, concept: concepts.get(f.chargeId)!, reason: 'Precio congelado por pago adelantado',
          amountCents: f._sum.amountCents!,
        }));
        return {
          id, bonuses, organizationName: payment.organization.name, accountId: payment.accountId, accountName: payment.account.name,
          amountCents: payment.amountCents, method: payment.method, ...providerOf(payment), paidAt: payment.paidAt,
          externalReference: payment.externalReference, reversal: payment.reversal,
          applied, advances, refundedCents, creditCents: credit > 0n ? credit : 0n,
        };
      });
    }),
  );

  return router;
}
