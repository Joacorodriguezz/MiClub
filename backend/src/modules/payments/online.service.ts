import { createHmac } from 'node:crypto';
import type { PaymentIntegration } from '@prisma/client';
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
import { getTransferDetails } from '../organizations/transfer-details';
import { getIntentResult } from './intent-result';
import { getAccountStatement, lockAccount, allocateOpenBalance, allocateToCharges } from '../finance/ledger.service';
import { appMethodFor, isAppPayment } from './entry';

const LINK_DAYS = 90;
const LINK_MIN_DAYS_LEFT = 30;
const CHECKOUT_HOURS = 24;
const RECONCILE_WINDOW_MS = 72 * 3600_000;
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
    where: { organizationId }, select: { provider: true, status: true, isActive: true, connectedAt: true },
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
      capabilities: provider.capabilities,
      lastReconciliation: await lastReconciliation(tx, organizationId, provider.id),
    });
  }
  return methods;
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
  const expires = Date.now() + STATE_MINUTES * 60_000;
  const state = crypto.sign('mp-oauth', `${organizationId}|${authUserId}|${expires}|${provider.id}`);
  return provider.authorizationUrl(state, verifierOf(crypto, state));
}

/** Una sola conexión activa por club: el resto se conserva para sus avisos y cobros en curso. */
async function makeActive(tx: TenantTransaction, organizationId: string, providerId: string) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`payment-method:${organizationId}`}, 0))::text`;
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
): Promise<void> {
  const { crypto } = requireOnline(services);
  const [org, user, expires, providerId] = (crypto.verify('mp-oauth', input.state) ?? '').split('|');
  if (org !== organizationId || user !== authUserId || !(Number(expires) > Date.now())) {
    throw new HttpError(400, 'La autorización venció o no corresponde a este club. Volvé a conectar');
  }
  const provider = requireProvider(services, providerId ?? legacyProviderId(services));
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
        connectedByUserId, connectedAt: new Date(),
      };
      await makeActive(tx, organizationId, provider.id);
      await tx.paymentIntegration.upsert({
        where: { organizationId_provider: { organizationId, provider: provider.id } },
        create: { organizationId, provider: provider.id, ...data },
        update: data,
      });
      await audit(tx, organizationId, {
        userId: connectedByUserId, entity: 'payment_integration', entityId: organizationId, action: 'connect',
        after: { provider: provider.id, providerUserId: tokens.providerUserId },
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict(`Esa cuenta de ${provider.displayName} ya está conectada a otro club`);
    throw error;
  }
}

/** Vuelve a usar un medio que el club ya tenía conectado, sin autorizarlo de nuevo. */
export async function activateMethod(
  tx: TenantTransaction, services: Services, organizationId: string, providerId: string, userId: string,
) {
  const provider = requireProvider(services, providerId);
  await makeActive(tx, organizationId, provider.id);
  const { count } = await tx.paymentIntegration.updateMany({
    where: { organizationId, provider: provider.id, status: 'CONNECTED' }, data: { isActive: true },
  });
  if (count === 0) throw conflict(`Primero hay que conectar la cuenta de ${provider.displayName}`);
  await audit(tx, organizationId, {
    userId, entity: 'payment_integration', entityId: organizationId, action: 'activate', after: { provider: provider.id },
  });
}

const sealed = (crypto: Crypto, organizationId: string, tokens: ProviderTokens) => ({
  providerUserId: tokens.providerUserId,
  accessTokenEnc: crypto.encrypt(tokens.accessToken, organizationId),
  refreshTokenEnc: tokens.refreshToken ? crypto.encrypt(tokens.refreshToken, organizationId) : null,
  tokenExpiresAt: tokens.expiresAt,
});

export async function disconnectAccount(
  tx: TenantTransaction, organizationId: string, providerId: string, userId: string | null,
) {
  const { count } = await tx.paymentIntegration.updateMany({
    where: { organizationId, provider: providerId, status: 'CONNECTED' }, data: { status: 'REVOKED' },
  });
  if (count > 0) {
    await audit(tx, organizationId, {
      userId, entity: 'payment_integration', entityId: organizationId, action: userId ? 'disconnect' : 'revoked',
      after: { provider: providerId },
    });
  }
}

/**
 * Ejecuta `call` con el token del club en ese proveedor. Lo renueva si está por vencer; si lo
 * rechazan, renueva una vez y si tampoco sirve marca la conexión como revocada.
 * Devuelve null cuando el club no está conectado.
 */
async function withAccessToken<T>(
  services: OnlineServices,
  organizationId: string,
  provider: PaymentProvider,
  call: (accessToken: string, context: ProviderContext) => Promise<T>,
): Promise<T | null> {
  const { client, crypto } = services;
  const open = (i: PaymentIntegration) => crypto.decrypt(i.accessTokenEnc, organizationId);
  const load = (tx: TenantTransaction) =>
    tx.paymentIntegration.findFirst({ where: { organizationId, provider: provider.id, status: 'CONNECTED' } });

  /** Renueva con la fila bloqueada: dos procesos no gastan el mismo refresh token. */
  const refresh = (usedTokenEnc: string) =>
    withTenant(organizationId, async (tx) => {
      await tx.$queryRaw`SELECT organization_id FROM payment_integrations
        WHERE organization_id = ${organizationId}::uuid AND provider = ${provider.id} FOR UPDATE`;
      const current = await load(tx);
      if (!current) return null;
      if (current.accessTokenEnc !== usedTokenEnc) return open(current);
      if (!current.refreshTokenEnc) throw new ProviderAuthError('Sin refresh token');
      const tokens = await provider.refresh(crypto.decrypt(current.refreshTokenEnc, organizationId));
      const data = sealed(crypto, organizationId, tokens);
      await tx.paymentIntegration.update({
        where: { organizationId_provider: { organizationId, provider: provider.id } },
        data: { ...data, refreshTokenEnc: data.refreshTokenEnc ?? current.refreshTokenEnc },
      });
      return tokens.accessToken;
    }, client);

  const integration = await withTenant(organizationId, load, client);
  if (!integration) return null;
  const context = { organizationId, accountId: integration.providerUserId };
  try {
    let token: string | null = open(integration);
    if (integration.tokenExpiresAt.getTime() - Date.now() < provider.refreshBeforeMs && integration.refreshTokenEnc) {
      token = await refresh(integration.accessTokenEnc).catch((error: unknown) => {
        // Si todavía no venció, un tropiezo al renovar no corta el cobro.
        if (integration.tokenExpiresAt.getTime() > Date.now()) return open(integration);
        throw error;
      });
    }
    if (!token) return null;
    try {
      return await call(token, context);
    } catch (error) {
      if (!(error instanceof ProviderAuthError)) throw error;
      const renewed = await refresh(integration.accessTokenEnc);
      return renewed ? await call(renewed, context) : null;
    }
  } catch (error) {
    if (!(error instanceof ProviderAuthError)) throw error;
    await withTenant(organizationId, (tx) => disconnectAccount(tx, organizationId, provider.id, null), client);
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
      await tx.organization.findFirstOrThrow({ where: { id: organizationId }, select: { name: true, color: true, secondaryColor: true } }),
      await tx.account.findFirstOrThrow({ where: { organizationId, id: accountId }, select: { name: true } }),
      await activeMethod(tx, services, organizationId),
      await getAccountStatement(tx, organizationId, accountId),
    ];
    // Solo pagos de la cuenta de este link.
    const result = intentId && UUID.test(intentId) ? await getIntentResult(tx, organizationId, accountId, intentId) : null;
    const people = await tx.person.findMany({ where: { organizationId, accountId }, select: { id: true, firstName: true } });
    const nameOf = new Map(people.map((p) => [p.id, p.firstName]));
    return {
      paymentStatus: result?.status ?? null,
      receipt: result?.receipt ?? null,
      transfer: await getTransferDetails(tx, organizationId),
      organizationName: organization.name,
      organizationColor: organization.color,
      organizationSecondaryColor: organization.secondaryColor,
      accountName: account.name,
      canPayOnline: paymentMethod?.ready ?? false,
      paymentMethod,
      debtCents: statement.totals.debtCents,
      charges: statement.charges
        .filter((c) => c.outstandingCents > 0n)
        .map((c) => ({
          id: c.id, concept: c.concept, dueDate: c.dueDate, period: c.period, overdue: c.overdue, outstandingCents: c.outstandingCents,
          status: c.status, personId: c.personId, personName: (c.personId && nameOf.get(c.personId)) || null,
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

  const { intent, provider } = await withTenant(organizationId, async (tx) => {
    const { charges } = await getAccountStatement(tx, organizationId, accountId);
    const open = charges.filter((c) => c.outstandingCents > 0n && (!chosen || chosen.includes(c.id)));
    if (open.length === 0) throw conflict('No hay nada pendiente de pago');
    const amountCents = open.reduce((acc, c) => acc + c.outstandingCents, 0n);
    const chargeIds = open.map((c) => c.id);
    const method = await activeMethod(tx, services, organizationId);
    const provider = method?.ready ? providerById(services, method.id) : undefined;
    if (!provider) throw conflict(notConnected(services, method?.name));
    // Tocar "pagar" dos veces vuelve al mismo checkout.
    const reusable = await tx.paymentIntent.findFirst({
      where: {
        organizationId, accountId, amountCents, status: 'CREATED', provider: provider.id, chargeIds: { equals: chargeIds },
        checkoutUrl: { not: null }, expiresAt: { gt: new Date(Date.now() + 3600_000) },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (reusable) return { intent: { ...reusable, title: '' }, provider };
    const created = await tx.paymentIntent.create({
      data: {
        organizationId, accountId, chargeIds, amountCents, provider: provider.id, expiresAt: new Date(Date.now() + CHECKOUT_HOURS * 3600_000),
      },
    });
    const title = open.length === 1 ? open[0]!.concept : `${open.length} cuotas del club`;
    return { intent: { ...created, title }, provider };
  }, client);
  if (intent.checkoutUrl) return { url: intent.checkoutUrl };

  const checkout = await withAccessToken(online, organizationId, provider, (accessToken, context) =>
    provider.createCheckout(accessToken, {
      intentId: intent.id, title: intent.title, amountCents: intent.amountCents, expiresAt: intent.expiresAt,
      returnUrl: returnUrl(intent.id),
    }, context),
  ).catch(() => {
    throw new HttpError(502, `${provider.displayName} no respondió. Probá de nuevo en unos minutos`);
  });
  if (!checkout) throw conflict(notConnected(services, provider.displayName));
  await withTenant(organizationId, (tx) =>
    tx.paymentIntent.update({
      where: { id: intent.id, organizationId }, data: { preferenceId: checkout.id, checkoutUrl: checkout.url },
    }), client);
  return { url: checkout.url };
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

  if (payment.status === 'REVERSED') {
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
  if (payment.currency !== CURRENCY || payment.amountCents <= 0n) return 'wrong-currency';

  const created = await tx.payment.create({
    data: {
      organizationId, accountId: intent.accountId, amountCents: payment.amountCents,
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

  const [row] = await client.$queryRaw<{ id: string | null }[]>`
    SELECT app_organization_by_provider_account(${provider.id}, ${notice.accountId}) AS id`;
  const organizationId = row?.id;
  // Un aviso de una cuenta que ya no está conectada se acepta y se ignora.
  if (!organizationId) return;
  const { eventKey, topic, resourceId } = notice;
  await withTenant(organizationId, async (tx) => {
    await tx.webhookEvent.createMany({
      data: [{ organizationId, provider: provider.id, eventKey, topic, resourceId }], skipDuplicates: true,
    });
    await enqueue(tx, organizationId, {
      type: 'payments.sync', payload: { resourceId, provider: provider.id }, dedupeKey: `payment:${provider.id}:${eventKey}`,
    });
  }, client);
  services.wakeWorker();
}

/** Trabajo `payments.sync`: el aviso solo dice "mirá este pago"; la verdad la da la API. */
export async function syncPayment(
  services: Services, organizationId: string, resourceId: string, providerId = legacyProviderId(services),
): Promise<string> {
  const online = requireOnline(services);
  const provider = providerById(services, providerId);
  if (!provider) throw new Error('El proveedor del aviso no está configurado');
  const found = await withAccessToken(online, organizationId, provider, async (token, context) => ({
    payment: await provider.getPayment(token, resourceId, context),
  }));
  let outcome = 'not-connected';
  if (found) {
    const { payment } = found;
    outcome = payment
      ? await withTenant(organizationId, (tx) => applyProviderPayment(tx, organizationId, provider, payment), services.client)
      : 'not-found';
  }
  await withTenant(organizationId, (tx) =>
    tx.webhookEvent.updateMany({
      where: { organizationId, provider: provider.id, resourceId, processedAt: null },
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
 * Trabajo `payments.reconcile`: compara lo que cambió en cada proveedor conectado (también los
 * que ya no son el activo) en las últimas 72 h con el ledger, aplica lo que falta y deja las
 * diferencias para revisión humana. Si un proveedor falla, los demás igual corren.
 */
export async function reconcile(services: Services, organizationId: string): Promise<void> {
  const online = requireOnline(services);
  const rows = await withTenant(organizationId, (tx) =>
    tx.paymentIntegration.findMany({ where: { organizationId, status: 'CONNECTED' }, select: { provider: true } }),
  services.client);
  const failures: unknown[] = [];
  for (const row of rows) {
    const provider = providerById(services, row.provider);
    if (!provider?.capabilities.reconciliation) continue;
    await reconcileProvider(online, organizationId, provider).catch((error: unknown) => failures.push(error));
  }
  if (failures.length > 0) throw failures[0];
}

async function reconcileProvider(services: OnlineServices, organizationId: string, provider: PaymentProvider) {
  const since = new Date(Date.now() - RECONCILE_WINDOW_MS);
  const payments = await withAccessToken(services, organizationId, provider, (token, context) => provider.listPayments(token, since, context));
  if (!payments) return;

  const discrepancies: { reference: string; amountCents: bigint; detail: string }[] = [];
  let createdCount = 0;
  for (const payment of payments) {
    const outcome = await withTenant(
      organizationId, (tx) => applyProviderPayment(tx, organizationId, provider, payment), services.client,
    );
    if (outcome === 'recorded') createdCount += 1;
    const detail = discrepancyOf(provider, outcome);
    if (detail) discrepancies.push({ reference: payment.id, amountCents: payment.amountCents, detail });
  }

  await withTenant(organizationId, async (tx) => {
    const seen = new Set(payments.map((p) => providerReference(provider, p.id)));
    const prefix = providerReference(provider, '');
    const recorded = await tx.payment.findMany({
      where: {
        organizationId, method: appMethodFor(provider.id), externalReference: { startsWith: prefix },
        reversal: null, paidAt: { gte: since },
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
      data: { organizationId, provider: provider.id, checkedCount: payments.length, createdCount, discrepancies: toJson(discrepancies) },
    });
  }, services.client);
}
