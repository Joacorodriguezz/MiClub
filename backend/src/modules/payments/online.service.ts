import { createHmac } from 'node:crypto';
import type { PaymentIntegration } from '@prisma/client';
import type { Services } from '../../config/services';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import {
  type PaymentProvider, ProviderAuthError, type ProviderPayment, type ProviderTokens,
} from '../../infrastructure/payments/provider';
import type { Crypto } from '../../infrastructure/crypto/crypto';
import { conflict, HttpError, isUniqueViolation, notFound } from '../../shared/errors/http-error';
import { CURRENCY } from '../../shared/utils/money';
import { audit, toJson } from '../audit/audit.service';
import { type AdvanceSlot, flagExcess, listAdvances, slotKey } from '../finance/advances';
import { advanceOptions, attachAdvances, resolveAdvances, totalOf } from '../finance/advances.service';
import { getAccountStatement, lockAccount, allocateOpenBalance, allocateToCharges } from '../finance/ledger.service';

const LINK_DAYS = 90;
const LINK_MIN_DAYS_LEFT = 30;
const CHECKOUT_HOURS = 24;
const REFRESH_BEFORE_MS = 15 * 24 * 3600_000;
const RECONCILE_WINDOW_MS = 72 * 3600_000;
const STATE_MINUTES = 15;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type OnlineServices = Services & { crypto: Crypto; payments: PaymentProvider };

export function requireOnline(services: Services): OnlineServices {
  if (!services.crypto || !services.payments) {
    throw new HttpError(503, 'El cobro con Mercado Pago no está configurado en este ambiente');
  }
  return services as OnlineServices;
}

// --- Conexión de la cuenta del club (OAuth) ---------------------------------

/** El `code_verifier` de PKCE se deriva del state: no hace falta guardarlo. */
const verifierOf = (crypto: Crypto, state: string) =>
  createHmac('sha256', crypto.sign('mp-pkce', state)).update(state).digest('base64url');

export function connectUrl(services: Services, organizationId: string, authUserId: string): string {
  const { crypto, payments } = requireOnline(services);
  const expires = Date.now() + STATE_MINUTES * 60_000;
  const state = crypto.sign('mp-oauth', `${organizationId}|${authUserId}|${expires}`);
  return payments.authorizationUrl(state, verifierOf(crypto, state));
}

/**
 * Termina la conexión. El state está atado al club y a la persona que la empezó, y la
 * llamada es autenticada: nadie puede completar la conexión de otro.
 */
export async function connectAccount(
  services: Services,
  organizationId: string,
  authUserId: string,
  input: { code: string; state: string },
  run: <T>(fn: (tx: TenantTransaction) => Promise<T>) => Promise<T>,
  userId: (tx: TenantTransaction) => Promise<string>,
): Promise<void> {
  const { crypto, payments } = requireOnline(services);
  const [org, user, expires] = (crypto.verify('mp-oauth', input.state) ?? '').split('|');
  if (org !== organizationId || user !== authUserId || !(Number(expires) > Date.now())) {
    throw new HttpError(400, 'La autorización venció o no corresponde a este club. Volvé a conectar');
  }
  let tokens: ProviderTokens;
  try {
    tokens = await payments.exchangeCode(input.code, verifierOf(crypto, input.state));
  } catch (error) {
    if (error instanceof ProviderAuthError) throw new HttpError(400, 'Mercado Pago rechazó la autorización. Volvé a conectar');
    throw new HttpError(502, 'Mercado Pago no respondió. Probá de nuevo en unos minutos');
  }
  try {
    await run(async (tx) => {
      const connectedByUserId = await userId(tx);
      const data = {
        ...sealed(crypto, organizationId, tokens), status: 'CONNECTED' as const, connectedByUserId, connectedAt: new Date(),
      };
      await tx.paymentIntegration.upsert({
        where: { organizationId }, create: { organizationId, ...data }, update: data,
      });
      await audit(tx, organizationId, {
        userId: connectedByUserId, entity: 'payment_integration', entityId: organizationId, action: 'connect',
        after: { providerUserId: tokens.providerUserId },
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict('Esa cuenta de Mercado Pago ya está conectada a otro club');
    throw error;
  }
}

const sealed = (crypto: Crypto, organizationId: string, tokens: ProviderTokens) => ({
  providerUserId: tokens.providerUserId,
  accessTokenEnc: crypto.encrypt(tokens.accessToken, organizationId),
  refreshTokenEnc: tokens.refreshToken ? crypto.encrypt(tokens.refreshToken, organizationId) : null,
  tokenExpiresAt: tokens.expiresAt,
});

export async function disconnectAccount(tx: TenantTransaction, organizationId: string, userId: string | null) {
  const { count } = await tx.paymentIntegration.updateMany({
    where: { organizationId, status: 'CONNECTED' }, data: { status: 'REVOKED' },
  });
  if (count > 0) {
    await audit(tx, organizationId, {
      userId, entity: 'payment_integration', entityId: organizationId, action: userId ? 'disconnect' : 'revoked',
    });
  }
}

/**
 * Ejecuta `call` con el token del club. Lo renueva si está por vencer; si Mercado Pago
 * lo rechaza, renueva una vez y si tampoco sirve marca la conexión como revocada.
 * Devuelve null cuando el club no está conectado.
 */
async function withAccessToken<T>(
  services: OnlineServices,
  organizationId: string,
  call: (accessToken: string) => Promise<T>,
): Promise<T | null> {
  const { client, crypto, payments } = services;
  const open = (i: PaymentIntegration) => crypto.decrypt(i.accessTokenEnc, organizationId);
  const load = (tx: TenantTransaction) =>
    tx.paymentIntegration.findFirst({ where: { organizationId, status: 'CONNECTED' } });

  /** Renueva con la fila bloqueada: dos procesos no gastan el mismo refresh token. */
  const refresh = (usedTokenEnc: string) =>
    withTenant(organizationId, async (tx) => {
      await tx.$queryRaw`SELECT organization_id FROM payment_integrations WHERE organization_id = ${organizationId}::uuid FOR UPDATE`;
      const current = await load(tx);
      if (!current) return null;
      if (current.accessTokenEnc !== usedTokenEnc) return open(current);
      if (!current.refreshTokenEnc) throw new ProviderAuthError('Sin refresh token');
      const tokens = await payments.refresh(crypto.decrypt(current.refreshTokenEnc, organizationId));
      const data = sealed(crypto, organizationId, tokens);
      await tx.paymentIntegration.update({
        where: { organizationId },
        data: { ...data, refreshTokenEnc: data.refreshTokenEnc ?? current.refreshTokenEnc },
      });
      return tokens.accessToken;
    }, client);

  const integration = await withTenant(organizationId, load, client);
  if (!integration) return null;
  try {
    let token: string | null = open(integration);
    if (integration.tokenExpiresAt.getTime() - Date.now() < REFRESH_BEFORE_MS && integration.refreshTokenEnc) {
      token = await refresh(integration.accessTokenEnc).catch((error: unknown) => {
        // Si todavía no venció, un tropiezo al renovar no corta el cobro.
        if (integration.tokenExpiresAt.getTime() > Date.now()) return open(integration);
        throw error;
      });
    }
    if (!token) return null;
    try {
      return await call(token);
    } catch (error) {
      if (!(error instanceof ProviderAuthError)) throw error;
      const renewed = await refresh(integration.accessTokenEnc);
      return renewed ? await call(renewed) : null;
    }
  } catch (error) {
    if (!(error instanceof ProviderAuthError)) throw error;
    await withTenant(organizationId, (tx) => disconnectAccount(tx, organizationId, null), client);
    return null;
  }
}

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
 * Con `intentId` (la vuelta de Mercado Pago) informa además si ese pago ya se registró:
 * la deuda sola no alcanza, porque se puede pagar una parte de las cuotas.
 */
export async function publicStatement(services: Services, token: string, intentId?: string) {
  const { organizationId, accountId } = await resolveLink(services, token);
  return withTenant(organizationId, async (tx) => {
    const [organization, account, integration, statement] = [
      await tx.organization.findFirstOrThrow({ where: { id: organizationId }, select: { name: true, color: true } }),
      await tx.account.findFirstOrThrow({ where: { organizationId, id: accountId }, select: { name: true } }),
      await tx.paymentIntegration.findFirst({ where: { organizationId, status: 'CONNECTED' }, select: { status: true } }),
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
      canPayOnline: Boolean(services.payments && integration),
      debtCents: statement.totals.debtCents,
      charges: statement.charges
        .filter((c) => c.outstandingCents > 0n)
        .map((c) => ({
          id: c.id, concept: c.concept, dueDate: c.dueDate, overdue: c.overdue, outstandingCents: c.outstandingCents,
        })),
      advances: statement.advances,
      advanceOptions: (await advanceOptions(tx, organizationId, accountId)).options,
    };
  }, services.client);
}

/** Pago desde el link público de la cuenta. */
export async function startCheckout(services: Services, token: string, chosen: string[] | undefined, advance?: AdvanceSlot[]) {
  const { organizationId, accountId } = await resolveLink(services, token);
  return startAccountCheckout(
    services, organizationId, accountId, chosen, (intentId) => `${services.frontendUrl}/pagar/${token}?volver=${intentId}`, advance,
  );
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
  advance: AdvanceSlot[] = [],
) {
  const online = requireOnline(services);
  const { client, payments } = online;

  const intent = await withTenant(organizationId, async (tx) => {
    const { charges } = await getAccountStatement(tx, organizationId, accountId);
    const open = charges.filter((c) => c.outstandingCents > 0n && (!chosen || chosen.includes(c.id)));
    const quotes = await resolveAdvances(tx, organizationId, accountId, advance);
    if (open.length === 0 && quotes.length === 0) throw conflict('No hay nada pendiente de pago');
    if (quotes.length > 0 && open.length !== charges.filter((c) => c.outstandingCents > 0n).length) {
      throw conflict('Para adelantar cuotas primero hay que pagar todo lo que se debe');
    }
    // El importe lo calcula siempre el servidor.
    const amountCents = open.reduce((acc, c) => acc + c.outstandingCents, 0n) + totalOf(quotes);
    const advances = quotes.map(({ year, month, personId, disciplineId, amountCents: cents }) => ({
      year, month, personId, disciplineId, amountCents: String(cents),
    }));
    const chargeIds = open.map((c) => c.id);
    // Tocar "pagar" dos veces vuelve al mismo checkout.
    const candidates = await tx.paymentIntent.findMany({
      where: {
        organizationId, accountId, amountCents, status: 'CREATED', chargeIds: { equals: chargeIds },
        checkoutUrl: { not: null }, expiresAt: { gt: new Date(Date.now() + 3600_000) },
      },
      orderBy: { createdAt: 'desc' },
    });
    const signature = (list: StoredAdvance[]) => list.map((a) => `${slotKey(a)}:${a.amountCents}`).sort().join();
    const reusable = candidates.find((c) => signature(storedAdvances(c.advances)) === signature(advances));
    if (reusable) return { ...reusable, title: '' };
    const created = await tx.paymentIntent.create({
      data: {
        organizationId, accountId, chargeIds, amountCents, expiresAt: new Date(Date.now() + CHECKOUT_HOURS * 3600_000),
        ...(advances.length > 0 ? { advances } : {}),
      },
    });
    const count = open.length + quotes.length;
    return { ...created, title: count === 1 && open[0] ? open[0].concept : `${count} cuotas del club` };
  }, client);
  if (intent.checkoutUrl) return { url: intent.checkoutUrl };

  const checkout = await withAccessToken(online, organizationId, (accessToken) =>
    payments.createCheckout(accessToken, {
      intentId: intent.id, title: intent.title, amountCents: intent.amountCents, expiresAt: intent.expiresAt,
      returnUrl: returnUrl(intent.id),
    }),
  ).catch(() => {
    throw new HttpError(502, 'Mercado Pago no respondió. Probá de nuevo en unos minutos');
  });
  if (!checkout) throw conflict('El club no tiene conectada su cuenta de Mercado Pago');
  await withTenant(organizationId, (tx) =>
    tx.paymentIntent.update({
      where: { id: intent.id, organizationId }, data: { preferenceId: checkout.id, checkoutUrl: checkout.url },
    }), client);
  return { url: checkout.url };
}

// --- Aplicación de pagos informados por el proveedor ------------------------

type StoredAdvance = AdvanceSlot & { amountCents: string };
const storedAdvances = (value: unknown) => (value ?? []) as StoredAdvance[];

/**
 * Reserva lo que la intención adelantaba. No adelanta dos veces una cuota (si mientras tanto el club
 * cargó el mismo adelanto) ni más de lo que entró: lo que quede afuera se marca como excedente.
 */
async function attachIntentAdvances(
  tx: TenantTransaction,
  organizationId: string,
  intent: { accountId: string; advances: unknown },
  paymentId: string,
  amountCents: bigint,
) {
  const stored = storedAdvances(intent.advances);
  if (stored.length === 0) return;
  const taken = new Set(
    (await listAdvances(tx, organizationId, { accountId: intent.accountId }))
      .filter((a) => a.status !== 'RELEASED').map(slotKey),
  );
  let left = amountCents;
  const quotes = [];
  for (const a of stored) {
    const cents = BigInt(a.amountCents);
    if (taken.has(slotKey(a)) || cents > left) continue;
    left -= cents;
    quotes.push({ ...a, amountCents: cents, personName: null, disciplineName: null });
  }
  await attachAdvances(tx, organizationId, intent.accountId, paymentId, quotes);
}

export const providerReference = (paymentId: string) => `mp:${paymentId}`;

export type ApplyOutcome =
  | 'recorded' | 'reversed' | 'unchanged' | 'ignored'
  | 'unknown-reference' | 'wrong-currency' | 'partial-refund' | 'reversed-but-approved';

/**
 * Lleva el estado de un pago del proveedor al ledger. Es idempotente: el lock de la
 * cuenta y la referencia única por club hacen que repetirlo no duplique nada.
 */
export async function applyProviderPayment(
  tx: TenantTransaction,
  organizationId: string,
  payment: ProviderPayment,
): Promise<ApplyOutcome> {
  // El club puede usar su cuenta para otras ventas: esas no son de MiClub.
  if (!payment.externalReference || !UUID.test(payment.externalReference)) return 'ignored';
  const intent = await tx.paymentIntent.findFirst({ where: { organizationId, id: payment.externalReference } });
  if (!intent) return 'unknown-reference';
  if (payment.status === 'OTHER') return 'ignored';
  await lockAccount(tx, intent.accountId);

  const existing = await tx.payment.findFirst({
    where: { organizationId, externalReference: providerReference(payment.id) },
    include: { reversal: true },
  });

  if (payment.status === 'REVERSED') {
    if (!existing || existing.reversal) return existing ? 'unchanged' : 'ignored';
    await tx.paymentReversal.create({
      data: { organizationId, paymentId: existing.id, userId: null, reason: 'Devolución o contracargo informado por Mercado Pago' },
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
      organizationId, accountId: intent.accountId, amountCents: payment.amountCents, method: 'MERCADO_PAGO',
      paidAt: payment.paidAt, externalReference: providerReference(payment.id),
    },
  });
  await attachIntentAdvances(tx, organizationId, intent, created.id, created.amountCents);
  await allocateToCharges(tx, organizationId, intent.accountId, created.id, intent.chargeIds);
  // Pago duplicado o deuda que cambió: la plata ya entró y queda identificada.
  await flagExcess(tx, organizationId, created.id, 'ONLINE_EXCESS');
  await tx.paymentIntent.update({ where: { id: intent.id, organizationId }, data: { status: 'PAID' } });
  await audit(tx, organizationId, {
    userId: null, entity: 'payment', entityId: created.id, action: 'provider-payment', after: { amountCents: created.amountCents },
  });
  return payment.refundedCents > 0n ? 'partial-refund' : 'recorded';
}

/** Trabajo `payments.sync`: el aviso solo dice "mirá este pago"; la verdad la da la API. */
export async function syncPayment(services: Services, organizationId: string, resourceId: string): Promise<string> {
  const online = requireOnline(services);
  const found = await withAccessToken(online, organizationId, async (token) => ({
    payment: await online.payments.getPayment(token, resourceId),
  }));
  let outcome = 'not-connected';
  if (found) {
    const { payment } = found;
    outcome = payment
      ? await withTenant(organizationId, (tx) => applyProviderPayment(tx, organizationId, payment), services.client)
      : 'not-found';
  }
  await withTenant(organizationId, (tx) =>
    tx.webhookEvent.updateMany({
      where: { organizationId, resourceId, processedAt: null }, data: { processedAt: new Date(), outcome },
    }), services.client);
  return outcome;
}

const DISCREPANCIES: Partial<Record<ApplyOutcome, string>> = {
  'unknown-reference': 'Mercado Pago tiene un pago con una referencia que no existe en MiClub',
  'wrong-currency': 'El pago está en otra moneda o tiene un monto inválido',
  'partial-refund': 'El pago tiene una devolución parcial: hay que ajustarla a mano',
  'reversed-but-approved': 'El pago está revertido en MiClub y aprobado en Mercado Pago',
};

/**
 * Trabajo `payments.reconcile`: compara lo que cambió en Mercado Pago en las últimas
 * 72 h con el ledger, aplica lo que falta y deja las diferencias para revisión humana.
 */
export async function reconcile(services: Services, organizationId: string): Promise<void> {
  const online = requireOnline(services);
  const since = new Date(Date.now() - RECONCILE_WINDOW_MS);
  const payments = await withAccessToken(online, organizationId, (token) => online.payments.listPayments(token, since));
  if (!payments) return;

  const discrepancies: { reference: string; amountCents: bigint; detail: string }[] = [];
  let createdCount = 0;
  for (const payment of payments) {
    const outcome = await withTenant(organizationId, (tx) => applyProviderPayment(tx, organizationId, payment), services.client);
    if (outcome === 'recorded') createdCount += 1;
    const detail = DISCREPANCIES[outcome];
    if (detail) discrepancies.push({ reference: payment.id, amountCents: payment.amountCents, detail });
  }

  await withTenant(organizationId, async (tx) => {
    const seen = new Set(payments.map((p) => providerReference(p.id)));
    const recorded = await tx.payment.findMany({
      where: { organizationId, method: 'MERCADO_PAGO', reversal: null, paidAt: { gte: since } },
      select: { externalReference: true, amountCents: true },
    });
    for (const p of recorded) {
      if (p.externalReference && !seen.has(p.externalReference)) {
        discrepancies.push({
          reference: p.externalReference.slice(3), amountCents: p.amountCents,
          detail: 'El pago está en MiClub y Mercado Pago no lo informa',
        });
      }
    }
    await tx.reconciliationRun.create({
      data: { organizationId, checkedCount: payments.length, createdCount, discrepancies: toJson(discrepancies) },
    });
  }, services.client);
}
