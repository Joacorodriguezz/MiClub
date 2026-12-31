import { createHmac } from 'node:crypto';
import type { Services } from '../../config/services';
import type { Crypto } from '../../infrastructure/crypto/crypto';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { enqueue } from '../../infrastructure/jobs/queue';
import { ProviderAuthError, type ProviderTokens } from '../../infrastructure/payments/provider';
import { conflict, HttpError, isUniqueViolation, notFound } from '../../shared/errors/http-error';
import { audit } from '../audit/audit.service';
import { stuckNotices } from './notices.service';
import { requireOnline, providersOf, providerById, requireProvider, legacyProviderId } from './providers';
import { dropRetainedCredentials, purgeRetiredAccounts, reinstateAccount, retireAccount } from './retired.service';

// Conectar, elegir y desconectar el medio de cobro del club.

const STATE_MINUTES = 15;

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
export async function listPaymentMethods(
  tx: TenantTransaction, services: Services, organizationId: string,
  /** Los avisos y las cuentas anteriores son cosa del dueño: al resto del equipo no se le mandan. */
  owner: boolean,
) {
  const rows = await tx.paymentIntegration.findMany({
    where: { organizationId },
    select: { provider: true, status: true, isActive: true, connectedAt: true, authFailedAt: true, providerUserId: true },
  });
  const retained = await tx.paymentRetiredAccount.findMany({
    where: { organizationId, accessTokenEnc: { not: null } },
    select: { provider: true, providerUserId: true, retiredAt: true, keepUntil: true }, orderBy: { retiredAt: 'asc' },
  });
  const methods = [];
  for (const provider of providersOf(services)) {
    const retainedAccounts = [];
    for (const r of retained.filter((a) => a.provider === provider.id)) {
      retainedAccounts.push({
        providerAccountId: r.providerUserId, retiredAt: r.retiredAt, keepUntil: r.keepUntil,
        openCheckouts: await openCheckouts(tx, organizationId, provider.id, r.providerUserId),
      });
    }
    const row = rows.find((r) => r.provider === provider.id);
    methods.push({
      id: provider.id,
      name: provider.displayName,
      status: row?.status ?? ('NOT_CONNECTED' as const),
      active: row?.isActive ?? false,
      ready: Boolean(row?.isActive && row.status === 'CONNECTED'),
      connectedAt: row?.connectedAt ?? null,
      ...(await connectionAlerts(tx, organizationId, provider.id, row)),
      ...(owner ? {} : { pendingNotices: 0 }),
      retainedAccounts: owner ? retainedAccounts : [],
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

export const lockPaymentMethod = (tx: TenantTransaction, organizationId: string) =>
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

/** Dejar de usar una cuenta anterior que todavía se consulta. Con cobros abiertos hay que confirmarlo. */
export async function removeRetainedAccount(
  tx: TenantTransaction, organizationId: string, provider: string, providerUserId: string, userId: string, confirmed: boolean,
) {
  await lockPaymentMethod(tx, organizationId);
  const open = await openCheckouts(tx, organizationId, provider, providerUserId);
  if (!await dropRetainedCredentials(tx, organizationId, provider, providerUserId)) {
    throw notFound('No se conservan credenciales de esa cuenta');
  }
  // La transacción deshace el borrado si falta la confirmación.
  if (open > 0 && !confirmed) {
    throw new HttpError(
      409,
      `Hay ${open === 1 ? 'un cobro abierto' : `${open} cobros abiertos`} de esa cuenta que quedarían sin seguimiento: esos pagos no se van a acreditar solos (vas a ver el aviso). Confirmá para quitarla igual.`,
      { openCheckouts: open },
    );
  }
  await audit(tx, organizationId, {
    userId, entity: 'payment_integration', entityId: organizationId, action: 'remove-retained',
    after: { provider, providerUserId, openCheckouts: open },
  });
}
