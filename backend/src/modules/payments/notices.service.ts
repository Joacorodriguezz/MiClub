import type { Services } from '../../config/services';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { enqueue } from '../../infrastructure/jobs/queue';
import { providerName } from '../../infrastructure/payments/info';
import type { PaymentProvider, ProviderPayment } from '../../infrastructure/payments/provider';
import { badRequest, HttpError, notFound } from '../../shared/errors/http-error';
import { audit } from '../audit/audit.service';
import { refundedByPayment } from '../finance/advances';
import { isSurplus } from './intent-payments';
import { closeAccount } from './retired.service';

export const NOTICE_REASONS = ['account-unavailable', 'not-found', 'provider-error', 'duplicate'] as const;

/** Por qué un aviso pendiente necesita que lo mire alguien. */
const noticeReason = ({ outcome }: { outcome: string | null }): (typeof NOTICE_REASONS)[number] =>
  outcome === 'not-found' || outcome === 'provider-error' || outcome === 'duplicate' ? outcome : 'account-unavailable';

/**
 * Avisos para que el dueño revise (ADR 0003): los de una cuenta sin credenciales usables (se procesan
 * cuando se vuelve a conectar), los de un pago que el proveedor siguió sin mostrar o no dejó
 * consultar, y los cobros repetidos. El dueño puede cerrarlos. Los que están en la cola no cuentan.
 */
export async function stuckNotices(tx: TenantTransaction, organizationId: string, provider?: string) {
  const [events, connected, retired] = [
    await tx.webhookEvent.findMany({
      where: { organizationId, processedAt: null, ...(provider ? { provider } : {}) }, orderBy: { receivedAt: 'asc' },
    }),
    await tx.paymentIntegration.findMany({
      where: { organizationId, status: 'CONNECTED' }, select: { provider: true, providerUserId: true },
    }),
    await tx.paymentRetiredAccount.findMany({
      where: { organizationId, accessTokenEnc: { not: null } }, select: { provider: true, providerUserId: true },
    }),
  ];
  return events.filter((event) => {
    // Se puede consultar, pero hay algo que solo puede resolver una persona.
    if (noticeReason(event) !== 'account-unavailable') return true;
    // Sin cuenta anotada (anterior a guardarla): se consulta con la conectada.
    if (event.providerUserId === null) return !connected.some((c) => c.provider === event.provider);
    return ![...connected, ...retired].some((c) => c.provider === event.provider && c.providerUserId === event.providerUserId);
  });
}

type StuckNotice = Awaited<ReturnType<typeof stuckNotices>>[number];

/** Con qué pago asentado o cobro iniciado coincide un aviso: familia y monto. */
async function matchNotices(
  tx: TenantTransaction, organizationId: string, notices: StuckNotice[], providers: readonly PaymentProvider[],
) {
  const reference = (n: StuckNotice) => {
    const prefix = providers.find((p) => p.id === n.provider)?.referencePrefix;
    return prefix ? `${prefix}:${n.resourceId}` : null;
  };
  const payments = await tx.payment.findMany({
    where: { organizationId, externalReference: { in: notices.flatMap((n) => reference(n) ?? []) } },
    select: { id: true, externalReference: true, amountCents: true, paidAt: true, intentId: true, account: { select: { id: true, name: true } }, reversal: { select: { paymentId: true } } },
  });
  const intents = await tx.paymentIntent.findMany({
    where: { organizationId, id: { in: notices.flatMap((n) => n.intentId ?? []) } },
    select: { id: true, amountCents: true, account: { select: { id: true, name: true } } },
  });
  // Los pagos de cada cobro repetido, para saber si el del aviso sigue estando de más.
  const cobros = payments.flatMap((p) => p.intentId ?? []);
  const siblings = await tx.payment.findMany({
    where: { organizationId, intentId: { in: cobros } },
    select: { id: true, intentId: true, amountCents: true, reversal: { select: { paymentId: true } } },
  });
  const totals = await tx.paymentIntent.findMany({
    where: { organizationId, id: { in: cobros } }, select: { id: true, amountCents: true },
  });
  const refunded = await refundedByPayment(tx, organizationId, siblings.map((p) => p.id));
  const surplus = ({ id, intentId }: { id: string; intentId: string | null }) => {
    const total = totals.find((t) => t.id === intentId);
    return total !== undefined && isSurplus(total.amountCents, siblings.filter((p) => p.intentId === intentId), id, refunded);
  };
  return new Map(notices.map((n) => {
    const payment = payments.find((p) => p.externalReference === reference(n));
    const intent = intents.find((i) => i.id === n.intentId);
    const match = payment
      ? {
        family: payment.account, amountCents: payment.amountCents, paymentId: payment.id, reversed: Boolean(payment.reversal),
        paidAt: payment.paidAt, surplus: surplus(payment),
      }
      : intent
        ? {
          family: intent.account, paymentId: null, reversed: false, paidAt: null, surplus: false,
          amountCents: n.paymentStatus === 'PARTIAL_REFUND' ? intent.amountCents : n.amountCents ?? intent.amountCents,
        }
        : null;
    return [n.id, match] as const;
  }));
}

/** Los avisos pendientes, agrupados por la cuenta del proveedor a la que pertenecen. */
export async function listNotices(tx: TenantTransaction, organizationId: string, providers: readonly PaymentProvider[]) {
  const notices = await stuckNotices(tx, organizationId);
  const matches = await matchNotices(tx, organizationId, notices, providers);
  const groups = new Map<string, { provider: string; providerName: string; providerAccountId: string | null; notices: unknown[] }>();
  for (const n of notices) {
    const key = `${n.provider}|${n.providerUserId ?? ''}`;
    const group = groups.get(key)
      ?? { provider: n.provider, providerName: providerName(n.provider), providerAccountId: n.providerUserId, notices: [] };
    group.notices.push({
      id: n.id, resourceId: n.resourceId, topic: n.topic, receivedAt: n.receivedAt,
      reason: noticeReason(n),
      paymentStatus: n.paymentStatus, refundedCents: n.paymentStatus === 'PARTIAL_REFUND' ? n.amountCents : null,
      match: matches.get(n.id) ?? null,
    });
    groups.set(key, group);
  }
  return [...groups.values()].map((g) => ({ ...g, count: g.notices.length }));
}

/** Cierra los avisos de una cuenta: todos, los de un motivo o uno puntual. No se borran. */
export async function dismissNotices(
  tx: TenantTransaction,
  organizationId: string,
  providers: readonly PaymentProvider[],
  input: {
    provider: string; providerAccountId: string | null; reason: string; stopNotices: boolean; confirmed: boolean;
    noticeId?: string; noticeIds?: string[]; onlyReason?: (typeof NOTICE_REASONS)[number];
  },
  userId: string,
) {
  const { noticeId, noticeIds, onlyReason } = input;
  // Dejar de recibir los de la cuenta es de la cuenta entera: no va con una selección.
  if (input.stopNotices && (noticeId || noticeIds || onlyReason)) throw badRequest('Para dejar de recibir sus avisos, cerrá los de toda la cuenta');
  const notices = (await stuckNotices(tx, organizationId, input.provider)).filter((n) =>
    n.providerUserId === input.providerAccountId && (!noticeId || n.id === noticeId) && (!noticeIds || noticeIds.includes(n.id))
      && (!onlyReason || noticeReason(n) === onlyReason));
  if (notices.length === 0) throw notFound('No hay avisos pendientes de esa cuenta');
  const matches = await matchNotices(tx, organizationId, notices, providers);
  const matched = [...matches.values()].filter(Boolean).length;
  if (matched > 0 && !input.confirmed) {
    throw new HttpError(
      409,
      `${matched === 1 ? 'Un aviso coincide' : `${matched} avisos coinciden`} con un cobro de una familia. Revisalo antes; si igual querés cerrarlos, confirmá.`,
      { matchedNotices: matched },
    );
  }
  const ids = notices.map((n) => n.id);
  // Otro proceso pudo cerrar alguno recién: se informa y se audita solo lo que se modificó.
  const closed = (await tx.webhookEvent.updateManyAndReturn({
    where: { organizationId, id: { in: ids }, processedAt: null }, data: { processedAt: new Date(), outcome: 'dismissed' },
    select: { id: true },
  })).map((event) => event.id);
  // Sin cuenta anotada no hay nada que cerrar.
  const stopNotices = input.stopNotices && input.providerAccountId !== null;
  if (stopNotices) await closeAccount(tx, organizationId, input.provider, input.providerAccountId!);
  await audit(tx, organizationId, {
    userId, entity: 'payment_notices', entityId: organizationId, action: 'dismiss',
    after: {
      provider: input.provider, providerAccountId: input.providerAccountId, noticeId, onlyReason, ids: closed, count: closed.length, reason: input.reason, stopNotices,
    },
  });
  return { dismissed: closed.length };
}

/**
 * Un pago consultado con la cuenta de un club que es de un cobro de otro (la misma cuenta del
 * proveedor cambió de club). Devuelve true si es ajeno: al dueño del cobro se le deja el aviso, con
 * lo que se sabe, y este club no ve nada.
 */
export async function routeToOwnerClub(
  services: Services, organizationId: string, provider: PaymentProvider, account: string, payment: ProviderPayment,
): Promise<boolean> {
  const reference = payment.externalReference;
  if (!reference || !/^[0-9a-f-]{36}$/i.test(reference)) return false;
  const [row] = await services.client.$queryRaw<{ id: string | null }[]>`
    SELECT app_organization_by_payment_intent(${reference}::uuid, ${provider.id}, ${account}) AS id`;
  const owner = row?.id;
  if (!owner || owner === organizationId) return false;
  if (payment.status === 'OTHER') return true;
  // Una devolución parcial llega como «aprobado» con monto devuelto.
  const partial = payment.status === 'APPROVED' && payment.refundedCents > 0n;
  const status = partial ? 'PARTIAL_REFUND' : payment.status;
  await withTenant(owner, async (tx) => {
    const recorded = await tx.payment.findFirst({
      where: { organizationId: owner, externalReference: `${provider.referencePrefix}:${payment.id}` },
      select: { reversal: { select: { paymentId: true } } },
    });
    // Ya reflejado en su ledger: no hay nada que avisar.
    if (status === 'APPROVED' ? recorded : status === 'REVERSED' ? !recorded || recorded.reversal : recorded?.reversal) return;
    const eventKey = `routed:${payment.id}:${status}${partial ? `:${payment.refundedCents}` : ''}`;
    const { count } = await tx.webhookEvent.createMany({
      data: [{
        organizationId: owner, provider: provider.id, eventKey, topic: 'payment', resourceId: payment.id,
        providerUserId: account, intentId: reference, amountCents: partial ? payment.refundedCents : payment.amountCents,
        paymentStatus: status,
      }],
      skipDuplicates: true,
    });
    // Si todavía conserva las credenciales de la cuenta, lo acredita solo.
    if (count > 0) {
      await enqueue(tx, owner, {
        type: 'payments.sync', payload: { resourceId: payment.id, provider: provider.id, account },
        dedupeKey: `payment:${provider.id}:${eventKey}`,
      });
    }
  }, services.client);
  services.wakeWorker();
  return true;
}
