import type { Services } from '../../config/services';
import { withTenant } from '../../infrastructure/database/tenant';
import { type PaymentProvider, type ProviderContext, type ProviderPayment } from '../../infrastructure/payments/provider';
import { toJson } from '../audit/audit.service';
import { withAccessToken } from './access-token';
import { providerReference, discrepancyOf, unlistedCutoff } from './decisions';
import { appMethodFor } from './entry';
import { pendingVersions } from './notice-lines';
import { routeToOwnerClub } from './notices.service';
import { type OnlineServices, requireOnline, providerById } from './providers';
import { purgeRetiredAccounts, withRetiredToken } from './retired.service';
import { applyProviderPayment } from './sync.service';

// Conciliar cada cuenta del club con el ledger.

const RECONCILE_WINDOW_MS = 72 * 3600_000;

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
  // Antes de preguntar: un aviso que llegue mientras tanto queda pendiente.
  const seenNotices = await withTenant(organizationId, (tx) => pendingVersions(tx, organizationId, provider.id), services.client);
  const failures: unknown[] = [];
  const found = new Map<string, { payment: ProviderPayment; account: string; retired: boolean }>();
  let listed = 0;
  // La cuenta conectada cambió o dejó de responder: no se puede afirmar que falte nada.
  let incomplete = false;
  for (const source of sources) {
    try {
      const page = source.retired
        ? await withRetiredToken(services, organizationId, provider, source.account, list)
        // Siempre la cuenta leída arriba: si cambió en el medio, lo de la nueva no es de esta.
        : await withAccessToken(services, organizationId, provider, list, source.account)
          ?? await withRetiredToken(services, organizationId, provider, source.account, list);
      if (!page) {
        incomplete ||= !source.retired;
        continue;
      }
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
    // Un aviso que se había quedado sin poder consultar este pago ya está resuelto.
    if (outcome !== 'unknown-reference') {
      await withTenant(organizationId, (tx) => tx.webhookEvent.updateMany({
        where: {
          organizationId, provider: provider.id, resourceId: payment.id, processedAt: null, outcome: { in: ['not-found', 'provider-error'] },
          AND: [
            { OR: [{ providerUserId: account }, { providerUserId: null }] },
            { OR: seenNotices.filter((n) => n.resourceId === payment.id).map(({ id, version }) => ({ id, version })) },
          ],
        },
        data: { processedAt: new Date(), outcome },
      }), services.client);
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
    const unlistedUntil = unlistedCutoff(change._max.retiredAt);
    // Con una cuenta sin responder tampoco se puede afirmar que falte.
    const recorded = failures.length > 0 || incomplete ? [] : await tx.payment.findMany({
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
