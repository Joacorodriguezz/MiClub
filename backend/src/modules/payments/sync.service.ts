import type { Services } from '../../config/services';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { enqueue } from '../../infrastructure/jobs/queue';
import { MERCADO_PAGO } from '../../infrastructure/payments/info';
import {
  type NotificationRequest, type PaymentProvider, type ProviderContext, type ProviderPayment,
} from '../../infrastructure/payments/provider';
import { badRequest, HttpError, notFound } from '../../shared/errors/http-error';
import { CURRENCY } from '../../shared/utils/money';
import { audit } from '../audit/audit.service';
import { flagExcess } from '../finance/advances';
import { lockAccount, allocateOpenBalance, allocateToCharges } from '../finance/ledger.service';
import { registerRefund } from '../finance/refunds';
import { carryAdvances } from './pass-advances';
import { withAccessToken } from './access-token';
import { UUID, type ApplyOutcome, providerReference } from './decisions';
import { appMethodFor, isAppPayment } from './entry';
import { attachIntentAdvances } from './intent-advances';
import { closeSettledDuplicates } from './intent-payments';
import { pendingVersions } from './notice-lines';
import { routeToOwnerClub } from './notices.service';
import { requireOnline, providersOf, providerById, legacyProvider, legacyProviderId } from './providers';
import { isClosedNotice, withRetiredToken } from './retired.service';

// Lo que informa el proveedor: recibir el aviso, consultarlo y llevarlo al ledger.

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
    const passAdvances = await carryAdvances(tx, organizationId, existing.id);
    await tx.paymentReversal.create({
      data: {
        organizationId, paymentId: existing.id, userId: null,
        reason: `Devolución o contracargo informado por ${provider.displayName}`,
      },
    });
    await passAdvances();
    await allocateOpenBalance(tx, organizationId, intent.accountId);
    // Si estaba para revisar como pago repetido, ya se devolvió.
    await tx.webhookEvent.updateMany({
      where: { organizationId, provider: provider.id, resourceId: payment.id, outcome: 'duplicate', processedAt: null },
      data: { processedAt: new Date(), outcome: 'reversed' },
    });
    // Si se devolvió el otro, el aviso del repetido tampoco queda: ya no sobra ninguno.
    await closeSettledDuplicates(tx, organizationId, intent.id);
    await audit(tx, organizationId, { userId: null, entity: 'payment', entityId: existing.id, action: 'provider-reversal' });
    return 'reversed';
  }

  if (existing) {
    if (existing.reversal) return 'reversed-but-approved';
    if (await registerRefund(tx, organizationId, existing.id, payment.refundedCents)) {
      await allocateOpenBalance(tx, organizationId, intent.accountId);
    }
    return payment.refundedCents > 0n ? 'partial-refund' : 'unchanged';
  }
  if (reversedReferences.includes(externalReference)) return 'reversed-but-approved';
  if (payment.currency !== CURRENCY || payment.amountCents <= 0n) return 'wrong-currency';
  // Una fecha futura no se le cree al proveedor: como mucho, ahora. La plata se acredita igual.
  const now = new Date();
  const atMostNow = (date: Date) => (date > now ? now : date);

  // Repetido si lo ya cobrado de esta intención cubría su monto (dos partes de un cobro no lo son).
  const { _sum: before } = await tx.payment.aggregate({
    where: { organizationId, intentId: intent.id, reversal: null }, _sum: { amountCents: true },
  });
  const created = await tx.payment.create({
    data: {
      organizationId, accountId: intent.accountId, intentId: intent.id, amountCents: payment.amountCents,
      method: appMethodFor(provider.id), provider: provider.id, paidAt: atMostNow(payment.paidAt), externalReference,
    },
  });
  // Primero se reserva lo adelantado (sin lo ya devuelto); después se aplica el resto.
  await attachIntentAdvances(tx, organizationId, intent, created.id, created.amountCents - payment.refundedCents, {
    approvedAt: payment.approvedAt && atMostNow(payment.approvedAt), refunded: payment.refundedCents > 0n,
  });
  await registerRefund(tx, organizationId, created.id, payment.refundedCents);
  await allocateToCharges(tx, organizationId, intent.accountId, created.id, intent.chargeIds);
  // Pago duplicado o deuda que cambió: la plata ya entró y queda identificada.
  await flagExcess(tx, organizationId, created.id, 'ONLINE_EXCESS');
  await tx.paymentIntent.update({ where: { id: intent.id, organizationId }, data: { status: 'PAID' } });
  // El mismo link pagado dos veces: se registra (la plata entró) y queda para que el dueño lo revise.
  if ((before.amountCents ?? 0n) >= intent.amountCents) {
    await tx.webhookEvent.createMany({
      data: [{
        organizationId, provider: provider.id, eventKey: `duplicate:${payment.id}`, topic: 'payment', resourceId: payment.id,
        providerUserId: intent.providerUserId, intentId: intent.id, amountCents: payment.amountCents,
        paymentStatus: 'APPROVED', outcome: 'duplicate',
      }],
      skipDuplicates: true,
    });
  }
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
  // Una línea por cuenta y pago; `eventKey` solo distingue una entrega de otra.
  const line = `${accountId}:${resourceId}`.slice(0, 200);
  // Un aviso de una cuenta que no está conectada ni tiene cobros recientes se acepta y se ignora.
  for (const { id: organizationId } of rows) {
    await withTenant(organizationId, async (tx) => {
      // De una cuenta cerrada y sin coincidencia: queda el registro, pero no suma pendientes.
      const ignored = await isClosedNotice(tx, organizationId, provider, accountId, resourceId);
      const save = () => tx.webhookEvent.createMany({
        data: [{
          organizationId, provider: provider.id, eventKey: line, topic, resourceId, providerUserId: accountId,
          ...(ignored ? { processedAt: new Date(), outcome: 'ignored' } : {}),
        }],
        skipDuplicates: true,
      });
      if (ignored) {
        await save();
        return;
      }
      const fresh = await enqueue(tx, organizationId, {
        type: 'payments.sync', payload: { resourceId, provider: provider.id, account: accountId },
        dedupeKey: `payment:${provider.id}:${accountId}:${eventKey}`,
      });
      // La misma entrega repetida no cambia nada; una nueva vuelve a abrir la línea de ese pago.
      if (!fresh) return;
      await save();
      const where = { organizationId, provider: provider.id, eventKey: line };
      await tx.webhookEvent.updateMany({ where, data: { version: { increment: 1 } } });
      await tx.webhookEvent.updateMany({
        where: { ...where, processedAt: { not: null } },
        data: { processedAt: null, outcome: null, receivedAt: new Date() },
      });
    }, client);
  }
  if (rows.length > 0) services.wakeWorker();
}

/** El trabajo agotó los reintentos con un error: el aviso queda a la vista del dueño. */
export const flagUnsynced = (
  services: Services, organizationId: string, resourceId: string, providerId = legacyProviderId(services), account?: string,
) => withTenant(organizationId, (tx) => tx.webhookEvent.updateMany({
  where: {
    organizationId, provider: providerId, resourceId, processedAt: null, outcome: null,
    ...(account ? { OR: [{ providerUserId: account }, { providerUserId: null }] } : {}),
  },
  data: { outcome: 'provider-error' },
}), services.client);

/**
 * Trabajo `payments.sync`: el aviso solo dice "mirá este pago"; la verdad la da la API, consultada
 * con las credenciales de la cuenta del aviso (la conectada o una retenida).
 */
export async function syncPayment(
  services: Services, organizationId: string, resourceId: string, providerId = legacyProviderId(services), account?: string,
  lastAttempt = false,
): Promise<string> {
  const online = requireOnline(services);
  const provider = providerById(services, providerId);
  if (!provider) throw new Error('El proveedor del aviso no está configurado');
  // La cuenta del aviso se fija acá; los anteriores a anotarla usan la de la conexión de hoy.
  const expected = account ?? (await withTenant(organizationId, (tx) => tx.paymentIntegration.findFirst({
    where: { organizationId, provider: provider.id }, select: { providerUserId: true },
  }), services.client))?.providerUserId;
  if (!expected) return 'not-connected';
  const seen = await withTenant(organizationId, (tx) => pendingVersions(tx, organizationId, provider.id, resourceId), services.client);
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
  // «No existe» nunca cierra: puede aparecer en un reintento. Agotados, queda marcado para el dueño.
  if (!payment && !lastAttempt) return outcome;
  await withTenant(organizationId, (tx) =>
    tx.webhookEvent.updateMany({
      // Solo con la cuenta que se consultó. El de un pago repetido lo resuelve una persona.
      where: {
        organizationId, provider: provider.id, resourceId, processedAt: null,
        AND: [
          { OR: seen.map(({ id, version }) => ({ id, version })) },
          { OR: [{ providerUserId: consulted }, { providerUserId: null }] },
          { OR: [{ outcome: null }, { outcome: { not: 'duplicate' } }] },
        ],
      },
      data: payment ? { processedAt: new Date(), outcome } : { outcome },
    }), services.client);
  return outcome;
}
