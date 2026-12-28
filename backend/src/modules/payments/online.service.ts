import { createHmac } from 'node:crypto';
import type { Services } from '../../config/services';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { MERCADO_PAGO } from '../../infrastructure/payments/info';
import {
  type NotificationRequest, type PaymentProvider, ProviderAuthError, type ProviderContext, type ProviderPayment, type ProviderTokens,
} from '../../infrastructure/payments/provider';
import { enqueue } from '../../infrastructure/jobs/queue';
import type { Crypto } from '../../infrastructure/crypto/crypto';
import { badRequest, conflict, HttpError, isUniqueViolation, notFound } from '../../shared/errors/http-error';
import { CURRENCY } from '../../shared/utils/money';
import { audit, toJson } from '../audit/audit.service';
import { getAccountStatement, lockAccount, allocateOpenBalance, allocateToCharges } from '../finance/ledger.service';
import { refreshCredentials } from './credentials';
import { appMethodFor, isAppPayment } from './entry';
import { routeToOwnerClub, stuckNotices } from './notices.service';
import { isClosedNotice, purgeRetiredAccounts, reinstateAccount, retireAccount, withRetiredToken } from './retired.service';

const LINK_DAYS = 90;
const LINK_MIN_DAYS_LEFT = 30;
const CHECKOUT_HOURS = 24;
/** Cuánto cuenta como abierto un checkout que el proveedor todavía no devolvió. */
const PREPARING_MS = 2 * 60_000;
const RECONCILE_WINDOW_MS = 72 * 3600_000;
/** Cuánto después de cambiar de cuenta puede asentarse todavía un pago de la anterior. */
const CHANGE_MARGIN_MS = 5 * 60_000;
const STATE_MINUTES = 15;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type OnlineServices = Services & { crypto: Crypto; payments: PaymentProvider };

export function requireOnline(services: Services): OnlineServices {
  if (!services.crypto || !services.payments) {
    throw new HttpError(503, 'El cobro online no está configurado en este ambiente');
  }
  return services as OnlineServices;
}

// --- Medios de cobro -----------------------------------------------------------

export const providersOf = (services: Services): PaymentProvider[] =>
  services.crypto && services.payments ? [services.payments, ...(services.otherPayments ?? [])] : [];

const providerById = (services: Services, id: string) => providersOf(services).find((p) => p.id === id);

function requireProvider(services: Services, id: string): PaymentProvider {
  requireOnline(services);
  const provider = providerById(services, id);
  if (!provider) throw notFound('Ese medio de cobro no está disponible');
  return provider;
}

/**
 * El proveedor de las rutas `/mercado-pago`, anteriores a ADR 0003: Mercado Pago, o el
 * predeterminado del ambiente si no está (el simulado en local).
 */
export const legacyProvider = (services: Services): PaymentProvider | undefined =>
  providerById(services, MERCADO_PAGO.id) ?? providersOf(services)[0];

export const legacyProviderId = (services: Services) => legacyProvider(services)?.id ?? MERCADO_PAGO.id;

/** El medio activo del club, para mostrar: nombre y si puede cobrar. Null si no conectó ninguno. */
export async function activeMethod(tx: TenantTransaction, services: Services, organizationId: string) {
  const row = await tx.paymentIntegration.findFirst({
    where: { organizationId, isActive: true }, select: { provider: true, status: true },
  });
  const provider = row && providerById(services, row.provider);
  return provider ? { id: provider.id, name: provider.displayName, ready: row.status === 'CONNECTED' } : null;
}

export const activePaymentMethod = (services: Services, organizationId: string) =>
  withTenant(organizationId, (tx) => activeMethod(tx, services, organizationId), services.client);

/** Los medios que el club puede conectar y cómo está cada uno. Sin credenciales. */
export async function listPaymentMethods(tx: TenantTransaction, services: Services, organizationId: string) {
  const rows = await tx.paymentIntegration.findMany({
    where: { organizationId },
    select: { provider: true, status: true, isActive: true, connectedAt: true, authFailedAt: true, providerUserId: true },
  });
  const methods = [];
  for (const provider of providersOf(services)) {
    const row = rows.find((r) => r.provider === provider.id);
    methods.push({
      id: provider.id,
      name: provider.displayName,
      status: row?.status ?? ('NOT_CONNECTED' as const),
      active: row?.isActive ?? false,
      ready: Boolean(row?.isActive && row.status === 'CONNECTED'),
      connectedAt: row?.connectedAt ?? null,
      ...(await connectionAlerts(tx, organizationId, provider.id, row)),
      capabilities: provider.capabilities,
      lastReconciliation: await lastReconciliation(tx, organizationId, provider.id),
    });
  }
  return methods;
}

/** Cobros iniciados con esa cuenta que todavía se pueden pagar (con `since`, los iniciados después). */
const openCheckouts = (
  tx: TenantTransaction, organizationId: string, provider: string, providerUserId: string, since?: Date,
) =>
  tx.paymentIntent.count({
    where: {
      organizationId, provider, status: 'CREATED', expiresAt: { gt: new Date() },
      AND: [
        { OR: [{ providerUserId }, { providerUserId: null }] },
        // También el que se está preparando: su link puede salir en cualquier momento.
        { OR: [{ checkoutUrl: { not: null } }, { preparingUntil: { gt: new Date() } }] },
      ],
      ...(since ? { createdAt: { gt: since } } : {}),
    },
  });

/** Lo que el dueño tiene que saber de una conexión, sea o no la activa. */
export async function connectionAlerts(
  tx: TenantTransaction, organizationId: string, provider: string,
  row: { status: string; providerUserId: string; authFailedAt: Date | null } | null | undefined,
) {
  const reconnectRequired = Boolean(row?.authFailedAt);
  return {
    openCheckouts: row && (row.status === 'CONNECTED' || reconnectRequired)
      ? await openCheckouts(tx, organizationId, provider, row.providerUserId) : 0,
    reconnectRequired,
    pendingNotices: (await stuckNotices(tx, organizationId, provider)).length,
  };
}

/**
 * Si la cuenta conectada tiene cobros abiertos, hace falta que el dueño confirme: antes de mandarlo
 * al proveedor y, al volver, solo si se abrió alguno desde entonces (`since`). Siempre antes de
 * canjear el código, que sirve una sola vez; recién al canjearlo se sabe si eligió otra cuenta.
 */
export async function requireConfirmationToReconnect(
  tx: TenantTransaction, organizationId: string, providerId: string, confirmed: boolean, since?: Date,
) {
  const row = await tx.paymentIntegration.findFirst({
    where: { organizationId, provider: providerId, OR: [{ status: 'CONNECTED' }, { authFailedAt: { not: null } }] },
    select: { providerUserId: true },
  });
  if (!row || confirmed) return;
  if (since && (await openCheckouts(tx, organizationId, providerId, row.providerUserId, since)) === 0) return;
  const open = await openCheckouts(tx, organizationId, providerId, row.providerUserId);
  if (open > 0) {
    throw new HttpError(
      409,
      `Hay ${open === 1 ? 'un cobro abierto' : `${open} cobros abiertos`} en la cuenta conectada. Si conectás otra, se siguen controlando hasta que venzan. Confirmá para continuar.`,
      { openCheckouts: open },
    );
  }
}

export async function lastReconciliation(tx: TenantTransaction, organizationId: string, provider: string) {
  const run = await tx.reconciliationRun.findFirst({ where: { organizationId, provider }, orderBy: { createdAt: 'desc' } });
  return run && { at: run.createdAt, checkedCount: run.checkedCount, createdCount: run.createdCount, discrepancies: run.discrepancies };
}

// --- Conexión de la cuenta del club ------------------------------------------

/** El `code_verifier` de PKCE se deriva del state: no hace falta guardarlo. */
const verifierOf = (crypto: Crypto, state: string) =>
  createHmac('sha256', crypto.sign('mp-pkce', state)).update(state).digest('base64url');

export function connectUrl(services: Services, organizationId: string, authUserId: string, providerId: string): string {
  const provider = requireProvider(services, providerId);
  const { crypto } = requireOnline(services);
  const now = Date.now();
  // El momento de emisión dice qué cobros ya vio el dueño al confirmar.
  const state = crypto.sign('mp-oauth', `${organizationId}|${authUserId}|${now + STATE_MINUTES * 60_000}|${provider.id}|${now}`);
  return provider.authorizationUrl(state, verifierOf(crypto, state));
}

/** La conexión que hoy recibe los cobros nuevos: proveedor y cuenta, sin credenciales. */
const activeAccount = (tx: TenantTransaction, organizationId: string) =>
  tx.paymentIntegration.findFirst({
    where: { organizationId, isActive: true }, select: { provider: true, providerUserId: true },
  });

/** Avisos de esa cuenta que llegaron mientras la conexión no servía: se vuelven a consultar. */
async function requeuePendingNotices(tx: TenantTransaction, organizationId: string, provider: string, account: string) {
  const events = await tx.webhookEvent.findMany({
    where: { organizationId, provider, processedAt: null, OR: [{ providerUserId: account }, { providerUserId: null }] },
    select: { resourceId: true }, distinct: ['resourceId'],
  });
  const now = Date.now();
  for (const { resourceId } of events) {
    await enqueue(tx, organizationId, {
      type: 'payments.sync', payload: { resourceId, provider, account },
      dedupeKey: `payment:${provider}:reconnect:${now}:${resourceId}`,
    });
  }
  return events.length;
}

const lockPaymentMethod = (tx: TenantTransaction, organizationId: string) =>
  tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`payment-method:${organizationId}`}, 0))::text`;

/** Una sola conexión activa por club: el resto se conserva para sus avisos y cobros en curso. */
async function makeActive(tx: TenantTransaction, organizationId: string, providerId: string) {
  await lockPaymentMethod(tx, organizationId);
  await tx.paymentIntegration.updateMany({
    where: { organizationId, provider: { not: providerId }, isActive: true }, data: { isActive: false },
  });
}

/**
 * Termina la conexión y deja ese medio como activo. El state está atado al club, a la persona
 * que la empezó y al proveedor, y la llamada es autenticada: nadie completa la conexión de otro.
 */
export async function connectAccount(
  services: Services,
  organizationId: string,
  authUserId: string,
  input: { code: string; state: string },
  run: <T>(fn: (tx: TenantTransaction) => Promise<T>) => Promise<T>,
  userId: (tx: TenantTransaction) => Promise<string>,
  confirmed = false,
): Promise<void> {
  const { crypto } = requireOnline(services);
  const [org, user, expires, providerId, issuedAt] = (crypto.verify('mp-oauth', input.state) ?? '').split('|');
  if (org !== organizationId || user !== authUserId || !(Number(expires) > Date.now())) {
    throw new HttpError(400, 'La autorización venció o no corresponde a este club. Volvé a conectar');
  }
  const provider = requireProvider(services, providerId ?? legacyProviderId(services));
  let pending = 0;
  // Después del canje ya no se rechaza: si la cuenta es otra, la anterior se retiene con lo abierto.
  await run((tx) => requireConfirmationToReconnect(tx, organizationId, provider.id, confirmed, new Date(Number(issuedAt ?? 0))));
  let tokens: ProviderTokens;
  try {
    tokens = await provider.exchangeCode(input.code, verifierOf(crypto, input.state));
  } catch (error) {
    if (error instanceof ProviderAuthError) throw new HttpError(400, `${provider.displayName} rechazó la autorización. Volvé a conectar`);
    throw new HttpError(502, `${provider.displayName} no respondió. Probá de nuevo en unos minutos`);
  }
  try {
    await run(async (tx) => {
      const connectedByUserId = await userId(tx);
      const data = {
        ...sealed(crypto, organizationId, tokens), status: 'CONNECTED' as const, isActive: true,
        connectedByUserId, connectedAt: new Date(), authFailedAt: null,
      };
      const previous = await activeAccount(tx, organizationId);
      await makeActive(tx, organizationId, provider.id);
      // Bloqueada antes de leerla: una renovación en curso guarda el token nuevo antes o después, no en el medio.
      await tx.$queryRaw`SELECT organization_id FROM payment_integrations
        WHERE organization_id = ${organizationId}::uuid AND provider = ${provider.id} FOR UPDATE`;
      const replaced = await tx.paymentIntegration.findFirst({
        where: { organizationId, provider: provider.id },
      });
      // Otra cuenta: la anterior queda registrada, con credenciales solo mientras tenga cobros abiertos.
      if (replaced && replaced.providerUserId !== tokens.providerUserId) {
        await retireAccount(tx, replaced, replaced.status === 'CONNECTED');
      }
      await reinstateAccount(tx, organizationId, provider.id, tokens.providerUserId);
      await tx.paymentIntegration.upsert({
        where: { organizationId_provider: { organizationId, provider: provider.id } },
        create: { organizationId, provider: provider.id, ...data },
        update: data,
      });
      await audit(tx, organizationId, {
        userId: connectedByUserId, entity: 'payment_integration', entityId: organizationId, action: 'connect',
        before: { active: previous, account: replaced?.providerUserId ?? null },
        after: { active: { provider: provider.id, providerUserId: tokens.providerUserId }, account: tokens.providerUserId },
      });
      pending = await requeuePendingNotices(tx, organizationId, provider.id, tokens.providerUserId);
      await purgeRetiredAccounts(tx, organizationId);
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict(`Esa cuenta de ${provider.displayName} ya está conectada a otro club`);
    throw error;
  }
  if (pending > 0) services.wakeWorker();
}

/** Vuelve a usar un medio que el club ya tenía conectado, sin autorizarlo de nuevo. */
export async function activateMethod(
  tx: TenantTransaction, services: Services, organizationId: string, providerId: string, userId: string,
) {
  const provider = requireProvider(services, providerId);
  const previous = await activeAccount(tx, organizationId);
  await makeActive(tx, organizationId, provider.id);
  const { count } = await tx.paymentIntegration.updateMany({
    where: { organizationId, provider: provider.id, status: 'CONNECTED' }, data: { isActive: true },
  });
  if (count === 0) throw conflict(`Primero hay que conectar la cuenta de ${provider.displayName}`);
  await audit(tx, organizationId, {
    userId, entity: 'payment_integration', entityId: organizationId, action: 'activate',
    before: previous, after: await activeAccount(tx, organizationId),
  });
}

const sealed = (crypto: Crypto, organizationId: string, tokens: ProviderTokens) => ({
  providerUserId: tokens.providerUserId,
  accessTokenEnc: crypto.encrypt(tokens.accessToken, organizationId),
  refreshTokenEnc: tokens.refreshToken ? crypto.encrypt(tokens.refreshToken, organizationId) : null,
  tokenExpiresAt: tokens.expiresAt,
});

/**
 * Desconectar. Con `userId` lo pide el dueño: si quedan cobros abiertos hace falta confirmarlo,
 * porque sus pagos no se van a acreditar solos. Sin `userId` es el proveedor que rechazó el acceso: la
 * conexión queda marcada y los avisos se siguen guardando hasta que se reconecte.
 */
export async function disconnectAccount(
  tx: TenantTransaction, organizationId: string, providerId: string, userId: string | null, confirmed = false,
  account?: string,
) {
  // Un link que se está generando termina antes, y sus cobros cuentan.
  await lockPaymentMethod(tx, organizationId);
  const row = await tx.paymentIntegration.findFirst({
    where: {
      organizationId, provider: providerId, ...(account ? { providerUserId: account } : {}),
      ...(userId ? { OR: [{ status: 'CONNECTED' }, { authFailedAt: { not: null } }] } : { status: 'CONNECTED' }),
    },
  });
  if (!row) return;
  const open = await openCheckouts(tx, organizationId, providerId, row.providerUserId);
  if (userId && open > 0 && !confirmed) {
    throw new HttpError(
      409,
      `Hay ${open === 1 ? 'un cobro abierto' : `${open} cobros abiertos`}: si desconectás, esos pagos no se van a acreditar solos (vas a ver el aviso). Confirmá para desconectar igual.`,
      { openCheckouts: open },
    );
  }
  // El dueño pide dejar de usar la cuenta: no se retienen credenciales, solo se guardan sus avisos.
  if (userId) await retireAccount(tx, row, false);
  await tx.paymentIntegration.update({
    where: { organizationId_provider: { organizationId, provider: providerId } },
    data: { status: 'REVOKED', authFailedAt: userId ? null : new Date() },
  });
  const before = { provider: row.provider, providerUserId: row.providerUserId, status: row.status };
  await audit(tx, organizationId, {
    userId, entity: 'payment_integration', entityId: organizationId, action: userId ? 'disconnect' : 'revoked',
    before, after: { ...before, status: 'REVOKED', openCheckouts: open },
  });
}

/**
 * Ejecuta `call` con el token de la cuenta conectada del club en ese proveedor. Con `account`, solo
 * si sigue siendo esa: una operación empezada con una cuenta nunca termina con otra. El acceso se
 * renueva si está por vencer; si lo rechazan, se renueva una vez y si tampoco sirve la conexión
 * queda revocada. Devuelve null cuando el club no tiene conectada esa cuenta.
 */
async function withAccessToken<T>(
  services: OnlineServices,
  organizationId: string,
  provider: PaymentProvider,
  call: (accessToken: string, context: ProviderContext) => Promise<T>,
  account?: string,
): Promise<T | null> {
  const { client, crypto } = services;
  const integration = await withTenant(organizationId, (tx) => tx.paymentIntegration.findFirst({
    where: { organizationId, provider: provider.id, status: 'CONNECTED', ...(account ? { providerUserId: account } : {}) },
  }), client);
  if (!integration) return null;
  const consulted = integration.providerUserId;
  const open = () => crypto.decrypt(integration.accessTokenEnc, organizationId);
  const refresh = () => refreshCredentials(services, organizationId, provider, consulted, integration.accessTokenEnc);
  const context = { organizationId, accountId: consulted };
  try {
    let token: string | null = open();
    if (integration.tokenExpiresAt.getTime() - Date.now() < provider.refreshBeforeMs && integration.refreshTokenEnc) {
      token = await refresh().catch((error: unknown) => {
        // Si todavía no venció, un tropiezo al renovar no corta el cobro.
        if (integration.tokenExpiresAt.getTime() > Date.now()) return open();
        throw error;
      });
    }
    if (!token) return null;
    try {
      return await call(token, context);
    } catch (error) {
      if (!(error instanceof ProviderAuthError)) throw error;
      const renewed = await refresh();
      return renewed ? await call(renewed, context) : null;
    }
  } catch (error) {
    if (!(error instanceof ProviderAuthError)) throw error;
    await withTenant(organizationId, (tx) => disconnectAccount(tx, organizationId, provider.id, null, false, consulted), client);
    return null;
  }
}

/** Mensaje cuando el club no puede cobrar online. */
const notConnected = (services: Services, name = legacyProvider(services)?.displayName) =>
  `El club no tiene conectada su cuenta de ${name}`;

// --- Link público de pago ---------------------------------------------------

/** Links de pago de varias cuentas. Reutiliza el vigente: reenviar no invalida el anterior. */
export async function paymentLinks(
  tx: TenantTransaction,
  services: Services,
  organizationId: string,
  accountIds: string[],
): Promise<Map<string, string>> {
  const { crypto, frontendUrl } = services;
  if (!crypto || accountIds.length === 0) return new Map();
  const day = 24 * 3600_000;
  const find = () =>
    tx.paymentLink.findMany({
      where: {
        organizationId, accountId: { in: accountIds }, revokedAt: null,
        expiresAt: { gt: new Date(Date.now() + LINK_MIN_DAYS_LEFT * day) },
      },
      orderBy: { createdAt: 'asc' },
    });
  const existing = new Set((await find()).map((l) => l.accountId));
  const missing = accountIds.filter((id) => !existing.has(id));
  if (missing.length > 0) {
    await tx.paymentLink.createMany({
      data: missing.map((accountId) => ({ organizationId, accountId, expiresAt: new Date(Date.now() + LINK_DAYS * day) })),
    });
  }
  return new Map((await find()).map((l) => [l.accountId, `${frontendUrl}/pagar/${crypto.sign('pay', l.id)}`]));
}

async function resolveLink(services: Services, token: string) {
  const linkId = services.crypto?.verify('pay', token);
  if (!linkId || !UUID.test(linkId)) throw notFound('El link de pago no es válido');
  const [link] = await services.client.$queryRaw<{ organization_id: string; account_id: string }[]>`
    SELECT organization_id, account_id FROM app_resolve_payment_link(${linkId}::uuid)`;
  if (!link) throw notFound('El link de pago venció. Pedile uno nuevo al club');
  return { organizationId: link.organization_id, accountId: link.account_id };
}

/**
 * Lo que ve quien abre el link: qué debe y por qué. Sin DNI, teléfono ni email.
 * Con `intentId` (la vuelta del proveedor) informa además si ese pago ya se registró:
 * la deuda sola no alcanza, porque se puede pagar una parte de las cuotas.
 */
export async function publicStatement(services: Services, token: string, intentId?: string) {
  const { organizationId, accountId } = await resolveLink(services, token);
  return withTenant(organizationId, async (tx) => {
    const [organization, account, paymentMethod, statement] = [
      await tx.organization.findFirstOrThrow({ where: { id: organizationId }, select: { name: true, color: true } }),
      await tx.account.findFirstOrThrow({ where: { organizationId, id: accountId }, select: { name: true } }),
      await activeMethod(tx, services, organizationId),
      await getAccountStatement(tx, organizationId, accountId),
    ];
    // Solo pagos de la cuenta de este link.
    const intent = intentId && UUID.test(intentId)
      ? await tx.paymentIntent.findFirst({ where: { organizationId, accountId, id: intentId }, select: { status: true } })
      : null;
    return {
      paymentStatus: intent ? (intent.status === 'PAID' ? 'PAID' as const : 'PENDING' as const) : null,
      organizationName: organization.name,
      organizationColor: organization.color,
      accountName: account.name,
      canPayOnline: paymentMethod?.ready ?? false,
      paymentMethod,
      debtCents: statement.totals.debtCents,
      charges: statement.charges
        .filter((c) => c.outstandingCents > 0n)
        .map((c) => ({
          id: c.id, concept: c.concept, dueDate: c.dueDate, overdue: c.overdue, outstandingCents: c.outstandingCents,
        })),
    };
  }, services.client);
}

/** Pago desde el link público de la cuenta. */
export async function startCheckout(services: Services, token: string, chosen: string[] | undefined) {
  const { organizationId, accountId } = await resolveLink(services, token);
  return startAccountCheckout(services, organizationId, accountId, chosen, (intentId) => `${services.frontendUrl}/pagar/${token}?volver=${intentId}`);
}

/**
 * Inicia el pago de una cuenta. Lo comparten el link público y la cuenta del socio: quien
 * llama ya comprobó que la persona puede pagar esa cuenta (el link firmado, o el vínculo
 * con RLS del socio). Esta función solo escribe la intención de pago, nunca el ledger.
 */
export async function startAccountCheckout(
  services: Services,
  organizationId: string,
  accountId: string,
  chosen: string[] | undefined,
  returnUrl: (intentId: string) => string,
) {
  const online = requireOnline(services);
  const { client } = online;

  const { intent, provider, account } = await withTenant(organizationId, async (tx) => {
    // El mismo lock que cambiar de cuenta: un cobro nuevo no se cruza con el cambio.
    await lockPaymentMethod(tx, organizationId);
    const { charges } = await getAccountStatement(tx, organizationId, accountId);
    const open = charges.filter((c) => c.outstandingCents > 0n && (!chosen || chosen.includes(c.id)));
    if (open.length === 0) throw conflict('No hay nada pendiente de pago');
    const amountCents = open.reduce((acc, c) => acc + c.outstandingCents, 0n);
    const chargeIds = open.map((c) => c.id);
    const method = await activeMethod(tx, services, organizationId);
    const provider = method?.ready ? providerById(services, method.id) : undefined;
    if (!provider) throw conflict(notConnected(services, method?.name));
    const { providerUserId } = await tx.paymentIntegration.findUniqueOrThrow({
      where: { organizationId_provider: { organizationId, provider: provider.id } }, select: { providerUserId: true },
    });
    // Tocar "pagar" dos veces vuelve al mismo checkout, si es de la misma cuenta del club. Uno que
    // todavía se está preparando también: los dos pedidos terminan con el mismo link.
    const reusable = await tx.paymentIntent.findFirst({
      where: {
        organizationId, accountId, amountCents, status: 'CREATED', provider: provider.id, chargeIds: { equals: chargeIds },
        providerUserId, expiresAt: { gt: new Date(Date.now() + 3600_000) },
        OR: [{ checkoutUrl: { not: null } }, { preparingUntil: { gt: new Date() } }],
      },
      orderBy: { createdAt: 'desc' },
    });
    const title = open.length === 1 ? open[0]!.concept : `${open.length} cuotas del club`;
    if (reusable?.checkoutUrl) return { intent: { ...reusable, title }, provider, account: providerUserId };
    const preparingUntil = new Date(Date.now() + PREPARING_MS);
    const intent = reusable
      ? await tx.paymentIntent.update({ where: { id: reusable.id, organizationId }, data: { preparingUntil } })
      : await tx.paymentIntent.create({
        data: {
          organizationId, accountId, chargeIds, amountCents, provider: provider.id, providerUserId, preparingUntil,
          expiresAt: new Date(Date.now() + CHECKOUT_HOURS * 3600_000),
        },
      });
    return { intent: { ...intent, title }, provider, account: providerUserId };
  }, client);
  if (intent.checkoutUrl) return { url: intent.checkoutUrl };

  const where = { id: intent.id, organizationId };
  const abandon = () => withTenant(organizationId, (tx) =>
    tx.paymentIntent.update({ where, data: { preparingUntil: null } }), client);
  // Sin transacción abierta mientras responde el proveedor.
  const checkout = await withAccessToken(online, organizationId, provider, (accessToken, context) =>
    provider.createCheckout(accessToken, {
      intentId: intent.id, title: intent.title, amountCents: intent.amountCents, expiresAt: intent.expiresAt,
      returnUrl: returnUrl(intent.id),
    }, context), account,
  ).catch(async () => {
    await abandon();
    throw new HttpError(502, `${provider.displayName} no respondió. Probá de nuevo en unos minutos`);
  });

  // Antes de entregar el link: la cuenta que lo creó tiene que seguir siendo la que cobra.
  const url = checkout && await withTenant(organizationId, async (tx) => {
    await lockPaymentMethod(tx, organizationId);
    const current = await tx.paymentIntegration.count({
      where: { organizationId, provider: provider.id, providerUserId: account, status: 'CONNECTED', isActive: true },
    });
    if (current === 0) return null;
    const { checkoutUrl } = await tx.paymentIntent.findUniqueOrThrow({ where, select: { checkoutUrl: true } });
    if (checkoutUrl) return checkoutUrl;
    await tx.paymentIntent.update({ where, data: { preferenceId: checkout.id, checkoutUrl: checkout.url, preparingUntil: null } });
    return checkout.url;
  }, client);
  if (!url) {
    await abandon();
    throw conflict('El medio de cobro del club cambió mientras se preparaba el pago. Volvé a intentar');
  }
  return { url };
}

// --- Aplicación de pagos informados por el proveedor ------------------------

export const providerReference = (provider: PaymentProvider, paymentId: string) =>
  `${provider.referencePrefix}:${paymentId}`;

export type ApplyOutcome =
  | 'recorded' | 'reversed' | 'unchanged' | 'ignored'
  | 'unknown-reference' | 'wrong-currency' | 'partial-refund' | 'reversed-but-approved' | 'reference-taken';

/**
 * Lleva el estado de un pago del proveedor al ledger. Es idempotente: el lock de la
 * cuenta y la referencia única (con el prefijo del proveedor) hacen que repetirlo no duplique nada.
 */
export async function applyProviderPayment(
  tx: TenantTransaction,
  organizationId: string,
  provider: PaymentProvider,
  payment: ProviderPayment,
): Promise<ApplyOutcome> {
  // El club puede usar su cuenta para otras ventas: esas no son de MiClub.
  if (!payment.externalReference || !UUID.test(payment.externalReference)) return 'ignored';
  // La intención tiene que ser de este club y de este proveedor, sea o no el activo hoy.
  const intent = await tx.paymentIntent.findFirst({
    where: { organizationId, id: payment.externalReference, provider: provider.id },
  });
  if (!intent) return 'unknown-reference';
  if (payment.status === 'OTHER') return 'ignored';
  await lockAccount(tx, intent.accountId);

  const externalReference = providerReference(provider, payment.id);
  const existing = await tx.payment.findFirst({
    where: { organizationId, externalReference },
    include: { reversal: true },
  });
  // Alguien cargó a mano un pago con esa referencia: lo resuelve una persona.
  if (existing && !isAppPayment(existing.method)) return 'reference-taken';
  // Se vuelve a leer con la cuenta bloqueada.
  const { reversedReferences } = await tx.paymentIntent.findUniqueOrThrow({
    where: { id: intent.id, organizationId }, select: { reversedReferences: true },
  });

  if (payment.status === 'REVERSED') {
    // Devuelto antes de haberlo acreditado: se recuerda, por si después llega un «aprobado» viejo.
    if (!existing && !reversedReferences.includes(externalReference)) {
      await tx.paymentIntent.update({
        where: { id: intent.id, organizationId }, data: { reversedReferences: { push: externalReference } },
      });
    }
    if (!existing || existing.reversal) return existing ? 'unchanged' : 'ignored';
    await tx.paymentReversal.create({
      data: {
        organizationId, paymentId: existing.id, userId: null,
        reason: `Devolución o contracargo informado por ${provider.displayName}`,
      },
    });
    await allocateOpenBalance(tx, organizationId, intent.accountId);
    await audit(tx, organizationId, { userId: null, entity: 'payment', entityId: existing.id, action: 'provider-reversal' });
    return 'reversed';
  }

  if (existing) {
    if (existing.reversal) return 'reversed-but-approved';
    return payment.refundedCents > 0n ? 'partial-refund' : 'unchanged';
  }
  if (reversedReferences.includes(externalReference)) return 'reversed-but-approved';
  if (payment.currency !== CURRENCY || payment.amountCents <= 0n) return 'wrong-currency';

  const created = await tx.payment.create({
    data: {
      organizationId, accountId: intent.accountId, intentId: intent.id, amountCents: payment.amountCents,
      method: appMethodFor(provider.id), provider: provider.id, paidAt: payment.paidAt, externalReference,
    },
  });
  await allocateToCharges(tx, organizationId, intent.accountId, created.id, intent.chargeIds);
  await tx.paymentIntent.update({ where: { id: intent.id, organizationId }, data: { status: 'PAID' } });
  await audit(tx, organizationId, {
    userId: null, entity: 'payment', entityId: created.id, action: 'provider-payment',
    after: { amountCents: created.amountCents, provider: provider.id },
  });
  return payment.refundedCents > 0n ? 'partial-refund' : 'recorded';
}

/**
 * Un aviso de un proveedor. No escribe plata: lo valida, lo deduplica y encola la consulta.
 * La cuenta que cobra dice de qué club es, aunque ese medio ya no sea el activo.
 */
export async function receiveNotification(services: Services, slug: string, request: NotificationRequest) {
  const { client } = requireOnline(services);
  const provider = slug === MERCADO_PAGO.webhookSlug
    ? legacyProvider(services)
    : providersOf(services).find((p) => p.webhookSlug === slug);
  if (!provider) throw notFound('Medio de cobro desconocido');
  const notice = provider.readNotification(request);
  if (notice.kind === 'invalid') throw badRequest('Aviso sin recurso');
  if (notice.kind === 'forged') throw new HttpError(401, 'Firma inválida');
  if (notice.kind === 'ignored') return;

  const { eventKey, topic, resourceId, accountId } = notice;
  const rows = await client.$queryRaw<{ id: string }[]>`
    SELECT id FROM app_organizations_by_provider_account(${provider.id}, ${accountId}) AS id`;
  // Un aviso de una cuenta que no está conectada ni tiene cobros recientes se acepta y se ignora.
  for (const { id: organizationId } of rows) {
    await withTenant(organizationId, async (tx) => {
      // De una cuenta cerrada y sin coincidencia: queda el registro, pero no suma pendientes.
      const ignored = await isClosedNotice(tx, organizationId, provider, accountId, resourceId);
      await tx.webhookEvent.createMany({
        data: [{
          organizationId, provider: provider.id, eventKey, topic, resourceId, providerUserId: accountId,
          ...(ignored ? { processedAt: new Date(), outcome: 'ignored' } : {}),
        }],
        skipDuplicates: true,
      });
      if (ignored) return;
      await enqueue(tx, organizationId, {
        type: 'payments.sync', payload: { resourceId, provider: provider.id, account: accountId },
        dedupeKey: `payment:${provider.id}:${eventKey}`,
      });
    }, client);
  }
  if (rows.length > 0) services.wakeWorker();
}

/**
 * Trabajo `payments.sync`: el aviso solo dice "mirá este pago"; la verdad la da la API, consultada
 * con las credenciales de la cuenta del aviso (la conectada o una retenida).
 */
export async function syncPayment(
  services: Services, organizationId: string, resourceId: string, providerId = legacyProviderId(services), account?: string,
): Promise<string> {
  const online = requireOnline(services);
  const provider = providerById(services, providerId);
  if (!provider) throw new Error('El proveedor del aviso no está configurado');
  // La cuenta del aviso se fija acá; los anteriores a anotarla usan la de la conexión de hoy.
  const expected = account ?? (await withTenant(organizationId, (tx) => tx.paymentIntegration.findFirst({
    where: { organizationId, provider: provider.id }, select: { providerUserId: true },
  }), services.client))?.providerUserId;
  if (!expected) return 'not-connected';
  const get = async (token: string, context: ProviderContext) =>
    ({ payment: await provider.getPayment(token, resourceId, context), consulted: context.accountId });
  const found = await withAccessToken(online, organizationId, provider, get, expected)
    ?? await withRetiredToken(online, organizationId, provider, expected, get);
  // Sin credenciales de esa cuenta el aviso queda pendiente: se reprocesa al reconectarla.
  if (!found) return 'not-connected';
  const { payment, consulted } = found;
  const outcome = payment
    ? await withTenant(organizationId, (tx) => applyProviderPayment(tx, organizationId, provider, payment), services.client)
    : 'not-found';
  if (payment && outcome === 'unknown-reference') {
    await routeToOwnerClub(services, organizationId, provider, consulted, payment);
  }
  await withTenant(organizationId, (tx) =>
    tx.webhookEvent.updateMany({
      where: {
        organizationId, provider: provider.id, resourceId, processedAt: null,
        // Solo se cierra con la cuenta que se consultó. «No existe» no cierra uno sin cuenta anotada.
        OR: [{ providerUserId: consulted }, ...(payment ? [{ providerUserId: null }] : [])],
      },
      data: { processedAt: new Date(), outcome },
    }), services.client);
  return outcome;
}

const discrepancyOf = (provider: PaymentProvider, outcome: ApplyOutcome): string | undefined => {
  const name = provider.displayName;
  return ({
    'unknown-reference': `${name} tiene un pago con una referencia que no existe en MiClub`,
    'wrong-currency': 'El pago está en otra moneda o tiene un monto inválido',
    'partial-refund': 'El pago tiene una devolución parcial: hay que ajustarla a mano',
    'reversed-but-approved': `El pago está revertido en MiClub y aprobado en ${name}`,
    'reference-taken': `Hay un pago cargado a mano con la referencia de este cobro de ${name}`,
  } as Partial<Record<ApplyOutcome, string>>)[outcome];
};

/**
 * Trabajo `payments.reconcile`: compara lo que cambió en cada proveedor (la cuenta conectada, sea
 * o no la activa, y las retenidas) en las últimas 72 h con el ledger, aplica lo que falta y deja
 * las diferencias para revisión humana. Si un proveedor falla, los demás igual corren.
 */
export async function reconcile(services: Services, organizationId: string): Promise<void> {
  const online = requireOnline(services);
  const rows = await withTenant(organizationId, async (tx) => {
    await purgeRetiredAccounts(tx, organizationId);
    return {
      connected: await tx.paymentIntegration.findMany({ where: { organizationId, status: 'CONNECTED' }, select: { provider: true } }),
      retired: await tx.paymentRetiredAccount.findMany({
        where: { organizationId, accessTokenEnc: { not: null } }, select: { provider: true, providerUserId: true },
      }),
    };
  }, services.client);
  const failures: unknown[] = [];
  for (const id of new Set([...rows.connected, ...rows.retired].map((r) => r.provider))) {
    const provider = providerById(services, id);
    if (!provider?.capabilities.reconciliation) continue;
    const retired = rows.retired.filter((r) => r.provider === id).map((r) => r.providerUserId);
    const connected = rows.connected.some((r) => r.provider === id);
    await reconcileProvider(online, organizationId, provider, connected, retired)
      .catch((error: unknown) => failures.push(error));
  }
  if (failures.length > 0) throw failures[0];
}

async function reconcileProvider(
  services: OnlineServices, organizationId: string, provider: PaymentProvider, connected: boolean, retired: string[],
) {
  const since = new Date(Date.now() - RECONCILE_WINDOW_MS);
  const list = (token: string, context: ProviderContext) => provider.listPayments(token, since, context);
  const current = connected
    ? await withTenant(organizationId, (tx) => tx.paymentIntegration.findFirst({
      where: { organizationId, provider: provider.id }, select: { providerUserId: true },
    }), services.client)
    : null;
  // Cada cuenta por separado: si una falla, las demás igual se concilian y el error sale al final.
  const sources = [
    ...(current ? [{ account: current.providerUserId, retired: false }] : []),
    ...retired.map((account) => ({ account, retired: true })),
  ];
  const failures: unknown[] = [];
  const found = new Map<string, { payment: ProviderPayment; account: string; retired: boolean }>();
  let listed = 0;
  for (const source of sources) {
    try {
      const page = source.retired
        ? await withRetiredToken(services, organizationId, provider, source.account, list)
        : await withAccessToken(services, organizationId, provider, list);
      if (!page) continue;
      listed += 1;
      for (const payment of page) if (!found.has(payment.id)) found.set(payment.id, { payment, ...source });
    } catch (error) {
      failures.push(error);
    }
  }
  if (listed === 0) {
    if (failures.length > 0) throw failures[0];
    return;
  }

  const discrepancies: { reference: string; amountCents: bigint; detail: string }[] = [];
  let createdCount = 0;
  let checkedCount = 0;
  for (const { payment, account, retired: fromRetired } of found.values()) {
    const outcome = await withTenant(
      organizationId, (tx) => applyProviderPayment(tx, organizationId, provider, payment), services.client,
    );
    // Lo que no es de este club no se le muestra: puede ser de otro que hoy usa la misma cuenta.
    if (outcome === 'unknown-reference') {
      const foreign = await routeToOwnerClub(services, organizationId, provider, account, payment);
      if (foreign || fromRetired) continue;
    }
    checkedCount += 1;
    if (outcome === 'recorded') createdCount += 1;
    const detail = discrepancyOf(provider, outcome);
    if (detail) discrepancies.push({ reference: payment.id, amountCents: payment.amountCents, detail });
  }

  await withTenant(organizationId, async (tx) => {
    const seen = new Set([...found.keys()].map((id) => providerReference(provider, id)));
    const prefix = providerReference(provider, '');
    // Lo asentado antes de un cambio pudo ser de una cuenta que ya no se consulta: que no aparezca
    // no prueba nada. Lo posterior se sigue comprobando.
    const change = await tx.paymentRetiredAccount.aggregate({
      where: {
        organizationId, provider: provider.id, accessTokenEnc: null,
        ...(current ? { providerUserId: { not: current.providerUserId } } : {}),
      },
      _max: { retiredAt: true },
    });
    const unlistedUntil = change._max.retiredAt && new Date(change._max.retiredAt.getTime() + CHANGE_MARGIN_MS);
    // Con una cuenta sin responder tampoco se puede afirmar que falte.
    const recorded = failures.length > 0 ? [] : await tx.payment.findMany({
      where: {
        organizationId, method: appMethodFor(provider.id), externalReference: { startsWith: prefix },
        reversal: null, paidAt: { gte: since },
        ...(unlistedUntil ? { createdAt: { gt: unlistedUntil } } : {}),
      },
      select: { externalReference: true, amountCents: true },
    });
    for (const p of recorded) {
      if (p.externalReference && !seen.has(p.externalReference)) {
        discrepancies.push({
          reference: p.externalReference.slice(prefix.length), amountCents: p.amountCents,
          detail: `El pago está en MiClub y ${provider.displayName} no lo informa`,
        });
      }
    }
    await tx.reconciliationRun.create({
      data: { organizationId, provider: provider.id, checkedCount, createdCount, discrepancies: toJson(discrepancies) },
    });
  }, services.client);
  if (failures.length > 0) throw failures[0];
}
