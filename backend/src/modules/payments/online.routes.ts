import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type { Services } from '../../config/services';
import { withTenant } from '../../infrastructure/database/tenant';
import { enqueue } from '../../infrastructure/jobs/queue';
import { badRequest, HttpError } from '../../shared/errors/http-error';
import { asyncHandler } from '../../shared/http/async-handler';
import { serialize, tenantRoute } from '../../shared/http/routes';
import { whatsappNumber } from '../../shared/utils/text';
import { advanceList } from '../../shared/validation/advance';
import { parseWith, text, uuid } from '../../shared/validation/body';
import type { SessionAuth } from '../../shared/types/session-auth';
import { listBalances } from '../finance/balances.service';
import {
  connectAccount, connectUrl, disconnectAccount, paymentLinks, publicStatement, requireOnline, startCheckout,
} from './online.service';

const callback = z.object({ code: text(500), state: text(500) });
const checkout = z.object({ chargeIds: z.array(uuid).min(1).max(200).optional(), advance: advanceList.optional() });
const collection = z.object({ accountIds: z.array(uuid).min(1).max(500).optional() });

const pesos = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' });

/** Conexión con Mercado Pago, links de pago y mensajes de cobranza. Requieren sesión. */
export function createCollectionRouter(services: Services | undefined, auth?: SessionAuth): Router {
  const router = Router();
  const deps = () => {
    if (!services) throw new HttpError(503, 'Servicio no configurado');
    return services;
  };

  router.get(
    '/mercado-pago',
    tenantRoute(auth, 'finance.view', ({ organizationId, run }) =>
      run(async (tx) => {
        const integration = await tx.paymentIntegration.findFirst({
          where: { organizationId }, select: { status: true, providerUserId: true, connectedAt: true },
        });
        const lastRun = await tx.reconciliationRun.findFirst({ where: { organizationId }, orderBy: { createdAt: 'desc' } });
        return {
          available: Boolean(deps().crypto && deps().payments),
          status: integration?.status ?? 'NOT_CONNECTED',
          providerUserId: integration?.providerUserId ?? null,
          connectedAt: integration?.connectedAt ?? null,
          lastReconciliation: lastRun && {
            at: lastRun.createdAt, checkedCount: lastRun.checkedCount, createdCount: lastRun.createdCount,
            discrepancies: lastRun.discrepancies,
          },
        };
      }),
    ),
  );
  router.post(
    '/mercado-pago/connect',
    tenantRoute(auth, 'owner', async ({ organizationId, authUserId }) => ({ url: connectUrl(deps(), organizationId, authUserId) })),
  );
  router.post(
    '/mercado-pago/callback',
    tenantRoute(
      auth, 'owner',
      ({ req, organizationId, authUserId, run, userId }) =>
        connectAccount(deps(), organizationId, authUserId, parseWith(callback, req.body), run, userId),
    ),
  );
  router.delete(
    '/mercado-pago',
    tenantRoute(
      auth, 'owner',
      ({ organizationId, run, userId }) => run(async (tx) => disconnectAccount(tx, organizationId, await userId(tx))),
    ),
  );
  router.post(
    '/mercado-pago/reconcile',
    tenantRoute(
      auth, 'transfers.reconcile',
      async ({ organizationId, run }) => {
        requireOnline(deps());
        // Una a pedido por minuto alcanza.
        const minute = new Date().toISOString().slice(0, 16);
        await run((tx) =>
          enqueue(tx, organizationId, { type: 'payments.reconcile', payload: {}, dedupeKey: `reconcile:manual:${minute}` }),
        );
        deps().wakeWorker();
      },
      { status: 202 },
    ),
  );

  // Mensajes de WhatsApp con el link de cada cuenta. Los envía una persona, uno por uno.
  router.post(
    '/collection-messages',
    tenantRoute(auth, 'debtors.notify', ({ req, organizationId, run }) => {
      const { accountIds } = parseWith(collection, req.body);
      return run(async (tx) => {
        const organization = await tx.organization.findFirstOrThrow({ where: { id: organizationId }, select: { name: true } });
        const { accounts } = await listBalances(tx, organizationId, { status: 'WITH_DEBT', accountIds, limit: 500 });
        const links = await paymentLinks(tx, deps(), organizationId, accounts.map((a) => a.id));
        return {
          messages: accounts.map((a) => {
            const link = links.get(a.id) ?? null;
            const message =
              `Hola! Te escribimos de ${organization.name}. ${a.name} tiene un saldo pendiente de ` +
              `${pesos.format(Number(a.debtCents) / 100)}.` +
              (link ? ` Podés ver el detalle y pagar acá: ${link}` : '');
            const number = whatsappNumber(a.phone);
            return {
              accountId: a.id, accountName: a.name, debtCents: a.debtCents, overdueCents: a.overdueCents, link, message,
              whatsappUrl: number ? `https://wa.me/${number}?text=${encodeURIComponent(message)}` : null,
            };
          }),
        };
      });
    }),
  );

  return router;
}

/** Rutas sin sesión: el link de pago del socio y el aviso de Mercado Pago. */
export function createPublicRouter(services: Services | undefined): Router {
  const router = Router();
  if (!services) return router;
  const limit = (max: number) =>
    rateLimit({ windowMs: 60_000, limit: max, standardHeaders: true, legacyHeaders: false, message: { error: 'Demasiados intentos. Esperá un minuto' } });

  router.get(
    '/public/pay/:token',
    limit(60),
    asyncHandler(async (req, res) => {
      res.json(serialize(await publicStatement(services, req.params.token ?? '', typeof req.query.pago === 'string' ? req.query.pago : undefined)));
    }),
  );
  router.post(
    '/public/pay/:token/checkout',
    limit(10),
    asyncHandler(async (req, res) => {
      const { chargeIds, advance } = parseWith(checkout, req.body);
      res.json(await startCheckout(services, req.params.token ?? '', chargeIds, advance));
    }),
  );

  router.post(
    '/webhooks/mercado-pago',
    asyncHandler(async (req, res) => {
      const { payments, client } = requireOnline(services);
      const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
      const data = (typeof body.data === 'object' && body.data !== null ? body.data : {}) as Record<string, unknown>;
      const resourceId = String(req.query['data.id'] ?? data.id ?? '');
      if (!/^[\w-]{1,64}$/.test(resourceId)) throw badRequest('Aviso sin recurso');
      const valid = payments.verifyNotification({
        signature: req.get('x-signature') ?? '', requestId: req.get('x-request-id') ?? '', resourceId,
      });
      if (!valid) throw new HttpError(401, 'Firma inválida');

      const topic = String(body.type ?? req.query.type ?? '').slice(0, 50);
      const [row] = await client.$queryRaw<{ id: string | null }[]>`
        SELECT app_organization_by_provider_user(${String(body.user_id ?? '')}) AS id`;
      const organizationId = row?.id;
      // Un aviso de otro tema o de una cuenta que ya no está conectada se acepta y se ignora.
      if (topic === 'payment' && organizationId) {
        const eventKey = `${String(body.id ?? '')}:${String(body.action ?? '')}:${resourceId}`.slice(0, 200);
        await withTenant(organizationId, async (tx) => {
          await tx.webhookEvent.createMany({
            data: [{ organizationId, eventKey, topic, resourceId }], skipDuplicates: true,
          });
          await enqueue(tx, organizationId, {
            type: 'payments.sync', payload: { resourceId }, dedupeKey: `payment:${eventKey}`,
          });
        }, client);
        services.wakeWorker();
      }
      res.json({ ok: true });
    }),
  );

  return router;
}
