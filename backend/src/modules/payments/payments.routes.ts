import { type Request, type Response, Router } from 'express';
import { badRequest, notFound } from '../../shared/errors/http-error';
import { asyncHandler } from '../../shared/http/async-handler';
import { tenantRoute } from '../../shared/http/routes';
import type { SessionAuth } from '../../shared/types/session-auth';
import { requireRole } from '../auth/requireRole';
import { tenantGuard } from '../auth/tenant-guard';
import { currentUserId, getTenant } from '../../shared/http/tenant-context';
import { centsToNumber, parseAmountCents } from '../../shared/utils/money';
import { parseUuid } from '../../shared/validation/ids';
import { type NewManualPayment, recordManualPayment, reverseManualPayment } from './payments.service';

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
  };
}

export function createPaymentsRouter(auth?: SessionAuth): Router {
  const router = Router();
  const requireTenant = tenantGuard(auth);
  // Punto de extensión: hoy OWNER y ADMIN pasan. OWNER asigna permisos a roles
  // administrativos (tesorero, cobrador); el modelo granular va en un PR aparte.
  const requireCobranza = requireRole('OWNER', 'ADMIN');

  router.post(
    '/accounts/:accountId/payments',
    requireTenant,
    requireCobranza,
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
    requireCobranza,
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

  // Constancia de pago. Es un recibo interno del club, no una factura.
  router.get(
    '/payments/:id/receipt',
    tenantRoute(auth, ({ req, organizationId, run }) => {
      const id = parseUuid(req.params.id, 'id');
      return run(async (tx) => {
        const payment = await tx.payment.findFirst({
          where: { organizationId, id },
          include: {
            organization: { select: { name: true } },
            account: { select: { name: true } },
            reversal: { select: { reason: true, createdAt: true } },
            allocations: { orderBy: { createdAt: 'asc' }, select: { amountCents: true, charge: { select: { concept: true } } } },
          },
        });
        if (!payment) throw notFound('Pago inexistente');
        return {
          id, organizationName: payment.organization.name, accountId: payment.accountId, accountName: payment.account.name,
          amountCents: payment.amountCents, method: payment.method, paidAt: payment.paidAt,
          externalReference: payment.externalReference, reversal: payment.reversal,
          applied: payment.allocations.map((a) => ({ concept: a.charge.concept, amountCents: a.amountCents })),
        };
      });
    }),
  );

  return router;
}
