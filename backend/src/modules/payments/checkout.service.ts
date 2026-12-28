import type { Services } from '../../config/services';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { conflict, HttpError, notFound } from '../../shared/errors/http-error';
import type { AdvanceSlot, AdvanceView } from '../finance/advances';
import { advanceOptions, resolveAdvances, totalOf } from '../finance/advances.service';
import { getAccountStatement } from '../finance/ledger.service';
import { getTransferDetails } from '../organizations/transfer-details';
import { withAccessToken } from './access-token';
import { activeMethod, lockPaymentMethod } from './connection.service';
import { UUID, selectCharges } from './decisions';
import { advancesSignature, storedAdvances } from './intent-advances';
import { optionRef, publicAccountName, publicAdvance, publicOption } from './public-view';
import { getIntentResult } from './intent-result';
import { requireOnline, providerById, legacyProvider } from './providers';

// Iniciar un cobro: el link de la cuenta, lo que ve quien lo abre y el checkout en el proveedor.

const LINK_DAYS = 90;

const LINK_MIN_DAYS_LEFT = 30;

const CHECKOUT_HOURS = 24;

/** Cuánto cuenta como abierto un checkout que el proveedor todavía no devolvió. */
const PREPARING_MS = 2 * 60_000;

/** Mensaje cuando el club no puede cobrar online. */
const notConnected = (services: Services, name = legacyProvider(services)?.displayName) =>
  `El club no tiene conectada su cuenta de ${name}`;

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
      // Sin sesión: de lo adelantado y lo bonificado no salen ids.
      receipt: result?.receipt ? {
        ...result.receipt,
        advances: statement.advances.filter((a) => a.paymentId === result.receipt!.id).map((a) => publicAdvance(a, nameOf)),
        bonuses: result.receipt.bonuses.map(({ concept, reason, amountCents }) => ({ concept, reason, amountCents })),
      } : null,
      transfer: await getTransferDetails(tx, organizationId),
      organizationName: organization.name,
      organizationColor: organization.color,
      organizationSecondaryColor: organization.secondaryColor,
      accountName: await publicAccountName(tx, organizationId, accountId, account.name),
      // Plata a favor de la cuenta y, de ella, la reservada para cuotas adelantadas.
      creditCents: statement.totals.creditCents,
      advanceCents: statement.totals.advanceCents,
      canPayOnline: paymentMethod?.ready ?? false,
      paymentMethod,
      debtCents: statement.totals.debtCents,
      charges: statement.charges
        .filter((c) => c.outstandingCents > 0n)
        .map((c) => ({
          id: c.id, concept: c.concept, dueDate: c.dueDate, period: c.period, overdue: c.overdue, outstandingCents: c.outstandingCents,
          status: c.status, personId: c.personId, personName: (c.personId && nameOf.get(c.personId)) || null,
        })),
      ...await publicAdvances(tx, organizationId, accountId, statement.advances),
    };
  }, services.client);
}

/** Los adelantos para el link público: sin ids ni estado interno. */
async function publicAdvances(tx: TenantTransaction, organizationId: string, accountId: string, advances: AdvanceView[]) {
  const people = await tx.person.findMany({ where: { organizationId, accountId }, select: { id: true, firstName: true } });
  const firstNames = new Map(people.map((p) => [p.id, p.firstName]));
  const { options, priceFrozen } = await advanceOptions(tx, organizationId, accountId);
  return {
    /** Si la cuota que se adelanta sube, no se paga la diferencia. */
    advancePriceFrozen: priceFrozen,
    advances: advances
      .filter((a) => a.status === 'PENDING' || a.status === 'APPLIED')
      .map((a) => publicAdvance(a, firstNames)),
    advanceOptions: options.map((o) => publicOption(accountId, o, firstNames)),
  };
}

/** Pago desde el link público de la cuenta. */
export async function startCheckout(services: Services, token: string, chosen: string[] | undefined, refs?: string[]) {
  const { organizationId, accountId } = await resolveLink(services, token);
  const advance = refs && await withTenant(organizationId, async (tx) => {
    const { options } = await advanceOptions(tx, organizationId, accountId);
    const byRef = new Map(options.map((o) => [optionRef(accountId, o), o]));
    return refs.map((ref) => {
      const option = byRef.get(ref);
      if (!option) throw conflict('Esa cuota ya no se puede adelantar. Actualizá la página');
      const { year, month, personId, disciplineId } = option;
      return { year, month, personId, disciplineId };
    });
  }, services.client);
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
  const { client } = online;

  const { intent, provider, account, previous } = await withTenant(organizationId, async (tx) => {
    // El mismo lock que cambiar de cuenta: un cobro nuevo no se cruza con el cambio.
    await lockPaymentMethod(tx, organizationId);
    const { charges } = await getAccountStatement(tx, organizationId, accountId);
    const selection = selectCharges(charges, chosen);
    const quotes = await resolveAdvances(tx, organizationId, accountId, advance);
    if (!selection && quotes.length === 0) throw conflict('No hay nada pendiente de pago');
    const chargeIds = selection?.chargeIds ?? [];
    if (quotes.length > 0 && chargeIds.length !== charges.filter((c) => c.outstandingCents > 0n).length) {
      throw conflict('Para adelantar cuotas primero hay que pagar todo lo que se debe');
    }
    // El importe lo calcula siempre el servidor.
    const amountCents = (selection?.amountCents ?? 0n) + totalOf(quotes);
    const count = chargeIds.length + quotes.length;
    const title = quotes.length === 0 && selection ? selection.title : `${count} ${count === 1 ? 'cuota' : 'cuotas'} del club`;
    const advances = quotes.map(({ year, month, personId, disciplineId, amountCents: cents, quotedDueDate }) => ({
      year, month, personId, disciplineId, amountCents: String(cents), quotedDueDate,
    }));
    const method = await activeMethod(tx, services, organizationId);
    const provider = method?.ready ? providerById(services, method.id) : undefined;
    if (!provider) throw conflict(notConnected(services, method?.name));
    const { providerUserId } = await tx.paymentIntegration.findUniqueOrThrow({
      where: { organizationId_provider: { organizationId, provider: provider.id } }, select: { providerUserId: true },
    });
    // Tocar "pagar" dos veces vuelve al mismo checkout, si es de la misma cuenta del club. Uno que
    // todavía se está preparando también: los dos pedidos terminan con el mismo link.
    const candidates = await tx.paymentIntent.findMany({
      where: {
        organizationId, accountId, amountCents, status: 'CREATED', provider: provider.id, chargeIds: { equals: chargeIds },
        providerUserId, expiresAt: { gt: new Date(Date.now() + 3600_000) },
        OR: [{ checkoutUrl: { not: null } }, { preparingUntil: { gt: new Date() } }],
      },
      orderBy: { createdAt: 'desc' },
    });
    const signature = advancesSignature(advances);
    const reusable = candidates.find((c) => advancesSignature(storedAdvances(c.advances)) === signature);
    if (reusable?.checkoutUrl) return { intent: { ...reusable, title }, provider, account: providerUserId, previous: null };
    // La marca de cada inicio es distinta: al fallar, repone la que había y no toca la de otro.
    const previous = reusable?.preparingUntil ?? null;
    const preparingUntil = new Date(Math.max(Date.now() + PREPARING_MS, (previous?.getTime() ?? 0) + 1));
    const intent = reusable
      ? await tx.paymentIntent.update({ where: { id: reusable.id, organizationId }, data: { preparingUntil } })
      : await tx.paymentIntent.create({
        data: {
          organizationId, accountId, chargeIds, amountCents, provider: provider.id, providerUserId, preparingUntil,
          expiresAt: new Date(Date.now() + CHECKOUT_HOURS * 3600_000),
          ...(advances.length > 0 ? { advances } : {}),
        },
      });
    return { intent: { ...intent, title }, provider, account: providerUserId, previous };
  }, client);
  if (intent.checkoutUrl) return { url: intent.checkoutUrl };

  const where = { id: intent.id, organizationId };
  const abandon = () => withTenant(organizationId, (tx) => tx.paymentIntent.updateMany({
    where: { ...where, preparingUntil: intent.preparingUntil },
    data: { preparingUntil: previous && previous.getTime() > Date.now() ? previous : null },
  }), client);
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
