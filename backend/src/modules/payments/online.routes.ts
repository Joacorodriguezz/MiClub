import { type Request, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type { Services } from '../../config/services';
import { enqueue } from '../../infrastructure/jobs/queue';
import { HttpError } from '../../shared/errors/http-error';
import { asyncHandler } from '../../shared/http/async-handler';
import { serialize, tenantRoute } from '../../shared/http/routes';
import { todayInArgentina } from '../../shared/utils/dates';
import { whatsappNumber } from '../../shared/utils/text';
import { parseUuid } from '../../shared/validation/ids';
import { parseWith, text, uuid } from '../../shared/validation/body';
import type { SessionAuth } from '../../shared/types/session-auth';
import { listBalances } from '../finance/balances.service';
import { activateMethod, activeMethod, connectAccount, connectionAlerts, connectUrl, disconnectAccount, lastReconciliation, listPaymentMethods, removeRetainedAccount, requireConfirmationToReconnect } from './connection.service';
import { legacyProviderId, providersOf, requireOnline } from './providers';
import { paymentLinks, publicStatement, startCheckout } from './checkout.service';
import { accountPeople, collectionText } from './collection-text';
import { receiveNotification } from './sync.service';
import { dismissNotices, listNotices, NOTICE_REASONS } from './notices.service';
import { recordAppRefund } from './payments.service';
import { confirmRefund } from './refund-check';
import { resolveSimulatedCheckout, simulatedCheckout } from './simulated.service';

const callback = z.object({ code: text(500), state: text(500) });
/** Por el link público las cuotas a adelantar se eligen por la referencia opaca que dio `GET /public/pay/:token`. */
const publicCheckout = z.object({
  chargeIds: z.array(uuid).min(1).max(200).optional(),
  advance: z.array(z.string().regex(/^[0-9a-f]{32}$/, 'referencia inválida')).min(1).max(200).optional(),
});
const simulated = z.object({ result: z.enum(['approve', 'pending', 'reject']) });
const provider = z.object({ provider: text(32) });
const collection = z.object({ accountIds: z.array(uuid).min(1).max(500).optional() });

const dismissal = z.object({
  provider: text(32), providerAccountId: text(200).nullable(), reason: text(500), stopNotices: z.boolean().default(false),
  noticeId: uuid.optional(), noticeIds: z.array(uuid).min(1).max(1000).optional(), onlyReason: z.enum(NOTICE_REASONS).optional(),
});
const CHECK_FIELDS = { status: true, attempts: true } as const;
/** Un intento que falló (un medio de cobro no respondió) se reintenta solo, pero no es «listo». */
const checkState = (job: { status: string; attempts: number } | null) =>
  job?.status === 'DONE' ? 'done' : job?.status === 'FAILED' || (job?.status === 'PENDING' && job.attempts > 0) ? 'failed' : 'running';

const refund = z.object({ reason: text(1000), repeated: z.boolean().default(false) });

/** Desconectar o reconectar con cobros abiertos pide `?confirm=true`. */
const confirmed = (req: Request) => req.query.confirm === 'true';

const pesos = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' });

/** Conexión de los medios de cobro, links de pago y mensajes de cobranza. Requieren sesión. */
export function createCollectionRouter(services: Services | undefined, auth?: SessionAuth): Router {
  const router = Router();
  const deps = () => {
    if (!services) throw new HttpError(503, 'Servicio no configurado');
    return services;
  };

  // --- Medios de cobro (ADR 0003) ---------------------------------------------
  const complete = tenantRoute(
    auth, 'owner',
    ({ req, organizationId, authUserId, run, userId }) =>
      connectAccount(deps(), organizationId, authUserId, parseWith(callback, req.body), run, userId, confirmed(req)),
  );
  const reconcileNow = tenantRoute(
    auth, 'transfers.reconcile',
    async ({ organizationId, run }) => {
      requireOnline(deps());
      // Una a pedido por minuto alcanza.
      const minute = new Date().toISOString().slice(0, 16);
      const dedupeKey = `reconcile:manual:${minute}`;
      // Si ya se pidió en este minuto, se dice cómo está ese: no que hay uno corriendo cuando no lo hay.
      const state = await run(async (tx) => {
        if (await enqueue(tx, organizationId, { type: 'payments.reconcile', payload: {}, dedupeKey })) return 'running';
        return checkState(await tx.job.findFirst({ where: { organizationId, dedupeKey }, select: CHECK_FIELDS }));
      });
      deps().wakeWorker();
      return { ok: true, state };
    },
    { status: 202 },
  );

  // Cómo va el último control pedido a mano.
  router.get(
    '/payment-methods/reconcile',
    tenantRoute(auth, 'transfers.reconcile', ({ organizationId, run }) =>
      run(async (tx) => ({
        state: checkState(await tx.job.findFirst({
          where: { organizationId, type: 'payments.reconcile', dedupeKey: { startsWith: 'reconcile:manual:' } },
          orderBy: { createdAt: 'desc' }, select: CHECK_FIELDS,
        })),
      })),
    ),
  );
  router.get(
    '/payment-methods',
    tenantRoute(auth, 'finance.view', ({ req, organizationId, run }) =>
      run(async (tx) => ({ methods: await listPaymentMethods(tx, deps(), organizationId, req.auth?.role === 'OWNER') })),
    ),
  );
  router.get(
    '/payment-methods/active',
    tenantRoute(auth, 'staff', ({ organizationId, run }) =>
      run(async (tx) => ({ paymentMethod: await activeMethod(tx, deps(), organizationId) })),
    ),
  );
  router.put(
    '/payment-methods/active',
    tenantRoute(auth, 'owner', async ({ req, organizationId, run, userId }) => {
      const { provider: id } = parseWith(provider, req.body);
      await run(async (tx) => activateMethod(tx, deps(), organizationId, id, await userId(tx)));
    }),
  );
  router.get(
    '/payment-methods/notices',
    tenantRoute(auth, 'owner', ({ organizationId, run }) =>
      run(async (tx) => ({ accounts: await listNotices(tx, organizationId, providersOf(deps())) }))),
  );
  router.post(
    '/payment-methods/notices/dismiss',
    tenantRoute(auth, 'owner', ({ req, organizationId, run, userId }) => {
      const input = parseWith(dismissal, req.body);
      return run(async (tx) => dismissNotices(
        tx, organizationId, providersOf(deps()), { ...input, confirmed: confirmed(req) }, await userId(tx),
      ));
    }),
  );
  router.post(
    '/accounts/:accountId/payments/:paymentId/refund',
    tenantRoute(auth, 'owner', ({ req, organizationId, run, userId }) => {
      const accountId = parseUuid(req.params.accountId, 'accountId');
      const paymentId = parseUuid(req.params.paymentId, 'paymentId');
      const { reason, repeated } = parseWith(refund, req.body);
      // Antes de registrar se le pregunta al medio de cobro: el ledger puede estar atrasado.
      return confirmRefund(deps(), organizationId, accountId, paymentId, repeated)
        .then(() => run(async (tx) => recordAppRefund(tx, organizationId, accountId, paymentId, await userId(tx), reason, repeated)));
    }),
  );
  router.post('/payment-methods/callback', complete);
  router.post('/payment-methods/reconcile', reconcileNow);
  router.post(
    '/payment-methods/:provider/connect',
    tenantRoute(auth, 'owner', async ({ req, organizationId, authUserId, run }) => {
      const id = req.params.provider ?? '';
      const url = connectUrl(deps(), organizationId, authUserId, id);
      await run((tx) => requireConfirmationToReconnect(tx, organizationId, id, confirmed(req)));
      return { url };
    }),
  );
  router.delete(
    '/payment-methods/:provider/retained-accounts/:providerAccountId',
    tenantRoute(auth, 'owner', ({ req, organizationId, run, userId }) =>
      run(async (tx) => removeRetainedAccount(
        tx, organizationId, req.params.provider ?? '', req.params.providerAccountId ?? '', await userId(tx), confirmed(req),
      ))),
  );
  router.delete(
    '/payment-methods/:provider',
    tenantRoute(auth, 'owner', ({ req, organizationId, run, userId }) =>
      run(async (tx) => disconnectAccount(tx, organizationId, req.params.provider ?? '', await userId(tx), confirmed(req)))),
  );

  // Las rutas anteriores a ADR 0003, que usa el frontend actual: Mercado Pago (o el simulado en local).
  router.get(
    '/mercado-pago',
    tenantRoute(auth, 'finance.view', ({ req, organizationId, run }) =>
      run(async (tx) => {
        const id = legacyProviderId(deps());
        const alerts = await connectionAlerts(tx, organizationId, id, await tx.paymentIntegration.findFirst({
          where: { organizationId, provider: id }, select: { status: true, providerUserId: true, authFailedAt: true },
        }));
        const integration = await tx.paymentIntegration.findFirst({
          where: { organizationId, provider: id },
          select: { status: true, providerUserId: true, connectedAt: true, authFailedAt: true },
        });
        return {
          available: Boolean(deps().crypto && deps().payments),
          status: integration?.status ?? 'NOT_CONNECTED',
          providerUserId: integration?.providerUserId ?? null,
          connectedAt: integration?.connectedAt ?? null,
          ...alerts,
          // Los avisos los resuelve el dueño: solo él sabe cuántos hay.
          pendingNotices: req.auth?.role === 'OWNER' ? alerts.pendingNotices : 0,
          lastReconciliation: await lastReconciliation(tx, organizationId, id),
        };
      }),
    ),
  );
  router.post(
    '/mercado-pago/connect',
    tenantRoute(auth, 'owner', async ({ req, organizationId, authUserId, run }) => {
      const id = legacyProviderId(deps());
      const url = connectUrl(deps(), organizationId, authUserId, id);
      await run((tx) => requireConfirmationToReconnect(tx, organizationId, id, confirmed(req)));
      return { url };
    }),
  );
  router.post('/mercado-pago/callback', complete);
  router.delete(
    '/mercado-pago',
    tenantRoute(auth, 'owner', ({ req, organizationId, run, userId }) =>
      run(async (tx) => disconnectAccount(tx, organizationId, legacyProviderId(deps()), await userId(tx), confirmed(req)))),
  );
  router.post('/mercado-pago/reconcile', reconcileNow);

  // Mensajes de WhatsApp con el link de cada cuenta. Los envía una persona, uno por uno.
  router.post(
    '/collection-messages',
    tenantRoute(auth, 'debtors.notify', ({ req, organizationId, run }) => {
      const { accountIds } = parseWith(collection, req.body);
      return run(async (tx) => {
        const organization = await tx.organization.findFirstOrThrow({ where: { id: organizationId }, select: { name: true } });
        const { accounts } = await listBalances(tx, organizationId, { status: 'WITH_DEBT', accountIds, limit: 500 });
        const people = await accountPeople(tx, organizationId, accounts.map((a) => a.id));
        const today = todayInArgentina();
        const links = await paymentLinks(tx, deps(), organizationId, accounts.map((a) => a.id));
        return {
          messages: accounts.map((a) => {
            const link = links.get(a.id) ?? null;
            const message = collectionText({
              club: organization.name, people: people.get(a.id) ?? [], amount: pesos.format(Number(a.debtCents) / 100), link, today,
            });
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

/** Rutas sin sesión: el link de pago del socio y los avisos de los proveedores. */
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
      const { chargeIds, advance } = parseWith(publicCheckout, req.body);
      res.json(await startCheckout(services, req.params.token ?? '', chargeIds, advance));
    }),
  );

  // La página de pago simulada (desarrollo y demo). Sin el proveedor simulado, 404.
  router.get(
    '/public/simulated-checkouts/:key',
    limit(60),
    asyncHandler(async (req, res) => {
      res.json(serialize(await simulatedCheckout(services, req.params.key ?? '')));
    }),
  );
  router.post(
    '/public/simulated-checkouts/:key',
    limit(20),
    asyncHandler(async (req, res) => {
      const { result } = parseWith(simulated, req.body);
      res.json(await resolveSimulatedCheckout(services, req.params.key ?? '', result));
    }),
  );

  router.post(
    '/webhooks/:provider',
    asyncHandler(async (req, res) => {
      const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
      await receiveNotification(services, req.params.provider ?? '', {
        query: req.query as Record<string, unknown>, body, header: (name) => req.get(name),
      });
      res.json({ ok: true });
    }),
  );

  return router;
}
