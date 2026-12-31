import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { PrismaClient, SimulatedPayment } from '@prisma/client';
import { safeEqual, type Crypto } from '../crypto/crypto';
import { withTenant } from '../database/tenant';
import { SIMULATED } from './info';
import type { NotificationRequest, PaymentProvider, ProviderPayment } from './provider';

export interface SimulatedProvider extends PaymentProvider {
  /** El aviso que este proveedor "manda" cuando cambia un pago, firmado como los demás lo firman. */
  notice(accountId: string, paymentId: string, status: string): NotificationRequest;
}

export const isSimulated = (provider: PaymentProvider): provider is SimulatedProvider =>
  provider.id === SIMULATED.id && 'notice' in provider;

/** Propósito de la clave que habilita a resolver un cobro simulado: la recibe solo quien lo inició. */
export const SIMULATED_KEY_PURPOSE = 'simulated-checkout';

const toPayment = (row: SimulatedPayment): ProviderPayment => ({
  id: row.id,
  status: row.status === 'APPROVED' ? 'APPROVED' : 'OTHER',
  amountCents: row.amountCents,
  refundedCents: 0n,
  currency: 'ARS',
  paidAt: row.updatedAt,
  approvedAt: row.status === 'APPROVED' ? row.updatedAt : null,
  externalReference: row.intentId,
});

/**
 * Proveedor de cobro SIMULADO (`PAYMENTS_PROVIDER=fake`, desarrollo y demo; nunca producción).
 * No habla con ningún servicio: el checkout es una página del frontend donde la persona elige
 * aprobar, dejar pendiente o rechazar. Esa elección queda en `simulated_payments`, que hace de
 * servidor del proveedor, y de ahí en más el cobro recorre el mismo camino que uno real: aviso
 * firmado, consulta del estado y ledger.
 */
export function createFakePayments(
  frontendUrl: string,
  deps: { client?: PrismaClient; crypto?: Crypto | null } = {},
): SimulatedProvider {
  const never = () => new Date(Date.now() + 365 * 24 * 3600_000);
  // Los avisos no salen del proceso: la clave no necesita sobrevivirlo y nadie de afuera la tiene.
  const secret = randomBytes(32);
  const sign = (accountId: string, paymentId: string, status: string) =>
    createHmac('sha256', secret).update(`${accountId}|${paymentId}|${status}`).digest('hex');
  const tokens = (providerUserId: string) => ({ providerUserId, accessToken: 'fake', refreshToken: null, expiresAt: never() });
  const { client, crypto } = deps;

  return {
    ...SIMULATED,
    capabilities: { notifications: true, reconciliation: true },
    refreshBeforeMs: 0,
    authorizationUrl: (state) => `${frontendUrl}/pago-simulado?conectar=${encodeURIComponent(state)}`,
    // Cada conexión es una "cuenta" distinta: una cuenta cobra para un solo club.
    exchangeCode: async () => tokens(`fake-${randomUUID()}`),
    refresh: async () => tokens('fake-provider-user'),
    createCheckout: async (_token, request, { organizationId }) => {
      const query = new URLSearchParams({
        ref: request.intentId, monto: String(request.amountCents), volver: request.returnUrl,
        ...(crypto ? { clave: crypto.sign(SIMULATED_KEY_PURPOSE, `${organizationId}|${request.intentId}`) } : {}),
      });
      return { id: `fake-${request.intentId}`, url: `${frontendUrl}/pago-simulado?${query}` };
    },
    getPayment: async (_token, paymentId, { organizationId }) => {
      if (!client || !/^[0-9a-f-]{36}$/i.test(paymentId)) return null;
      const row = await withTenant(organizationId, (tx) =>
        tx.simulatedPayment.findFirst({ where: { organizationId, id: paymentId } }), client);
      return row && toPayment(row);
    },
    listPayments: async (_token, since, { organizationId }) => {
      if (!client) return [];
      const rows = await withTenant(organizationId, (tx) =>
        tx.simulatedPayment.findMany({ where: { organizationId, updatedAt: { gte: since } } }), client);
      return rows.map(toPayment);
    },
    notice(accountId, paymentId, status) {
      const signature = sign(accountId, paymentId, status);
      return {
        query: {}, body: { account: accountId, payment: paymentId, status },
        header: (name) => (name === 'x-signature' ? signature : undefined),
      };
    },
    readNotification({ body, header }) {
      const [accountId, resourceId, status] = [body.account, body.payment, body.status].map((v) => String(v ?? ''));
      if (!safeEqual(Buffer.from(sign(accountId!, resourceId!, status!)), Buffer.from(header('x-signature') ?? ''))) {
        return { kind: 'forged' };
      }
      return { kind: 'payment', topic: 'payment', accountId: accountId!, resourceId: resourceId!, eventKey: `${resourceId}:${status}` };
    },
  };
}
