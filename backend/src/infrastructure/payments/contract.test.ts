import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createFakePayments } from './fake';
import { KNOWN_PROVIDERS } from './info';
import { createMercadoPago } from './mercadopago';
import { type NotificationRequest, type PaymentProvider, ProviderAuthError } from './provider';
import { createPaymentProviders } from './registry';

/**
 * El contrato de `provider.ts` (ADR 0003), igual para todos los adaptadores. Un proveedor nuevo
 * se suma a `HARNESSES` con sus respuestas simuladas; no habla con nadie.
 */
interface Harness {
  build(remoteStatus?: number): PaymentProvider;
  /** Un aviso auténtico y el mismo aviso apuntando a otro recurso (firma que ya no vale). */
  notification?: { valid: NotificationRequest; tampered: NotificationRequest; resourceId: string; accountId: string };
  /** Habla con un servidor que puede rechazar el acceso. */
  remote: boolean;
}

const request = (query: Record<string, unknown>, body: Record<string, unknown>, headers: Record<string, string>): NotificationRequest =>
  ({ query, body, header: (name) => headers[name] });

const mpEnv = { MP_CLIENT_ID: '1', MP_CLIENT_SECRET: 's', MP_WEBHOOK_SECRET: 'w', PUBLIC_API_URL: 'https://api.test' };
const mpPayment = { id: 55, status: 'approved', transaction_amount: 10.5, currency_id: 'ARS', date_approved: '2026-12-01T10:00:00Z', external_reference: 'ref' };
const mpFetch = (status?: number): typeof fetch => async (url) => {
  const path = new URL(String(url)).pathname;
  const body = path === '/oauth/token' ? { access_token: 'A', refresh_token: 'R', user_id: 7, expires_in: 3600 }
    : path === '/checkout/preferences' ? { id: 'pref', init_point: 'https://mp.test/pay' }
      : path === '/v1/payments/search' ? { results: [mpPayment] } : mpPayment;
  return new Response(JSON.stringify(body), { status: status ?? 200 });
};
const mpSignature = `ts=1,v1=${createHmac('sha256', 'w').update('id:55;request-id:r;ts:1;').digest('hex')}`;
const mpNotice = (id: string) => request(
  { 'data.id': id, type: 'payment' }, { id: 'n', type: 'payment', user_id: 7, data: { id } },
  { 'x-signature': mpSignature, 'x-request-id': 'r' },
);

const context = { organizationId: '00000000-0000-0000-0000-000000000001', accountId: '7' };
const simulated = createFakePayments('https://f.test');

const HARNESSES: Harness[] = [
  {
    build: (status) => createMercadoPago(mpEnv, 'https://f.test/volver', mpFetch(status))!,
    notification: { valid: mpNotice('55'), tampered: mpNotice('56'), resourceId: '55', accountId: '7' },
    remote: true,
  },
  {
    build: () => simulated,
    notification: {
      valid: simulated.notice('7', '55', 'APPROVED'),
      tampered: { ...simulated.notice('7', '55', 'APPROVED'), body: { account: '7', payment: '56', status: 'APPROVED' } },
      resourceId: '55', accountId: '7',
    },
    remote: false,
  },
];

describe.each(HARNESSES.map((h) => [h.build().displayName, h] as const))('contrato de proveedor: %s', (_name, harness) => {
  const provider = harness.build();

  it('tiene una identidad registrada y estable', () => {
    expect(provider.id).toMatch(/^[a-z][a-z0-9_]{1,31}$/);
    expect(provider.referencePrefix).toMatch(/^[a-z]+$/);
    expect(provider.webhookSlug).toMatch(/^[a-z-]+$/);
    expect(KNOWN_PROVIDERS).toContainEqual({
      id: provider.id, displayName: provider.displayName,
      referencePrefix: provider.referencePrefix, webhookSlug: provider.webhookSlug,
    });
  });

  it('conecta la cuenta del club y puede renovar el acceso', async () => {
    expect(provider.authorizationUrl('estado-123', 'verificador')).toContain('estado-123');
    for (const tokens of [await provider.exchangeCode('code', 'verificador'), await provider.refresh('R')]) {
      expect(tokens.providerUserId).toBeTruthy();
      expect(tokens.accessToken).toBeTruthy();
      expect(tokens.expiresAt.getTime()).toBeGreaterThan(Date.now());
    }
    expect(provider.refreshBeforeMs).toBeGreaterThanOrEqual(0);
  });

  it('crea un cobro y consulta pagos con montos en centavos', async () => {
    const checkout = await provider.createCheckout('A', {
      intentId: 'i', title: 'Cuota', amountCents: 1050n, returnUrl: 'https://f.test/pagar/x', expiresAt: new Date(),
    }, context);
    expect(checkout.id).toBeTruthy();
    expect(checkout.url).toMatch(/^https:/);
    const payments = [await provider.getPayment('A', '55', context), ...(await provider.listPayments('A', new Date(), context))];
    for (const payment of payments) {
      if (!payment) continue;
      expect(typeof payment.amountCents).toBe('bigint');
      expect(['APPROVED', 'REVERSED', 'OTHER']).toContain(payment.status);
    }
  });

  it('nunca acepta un aviso sin autenticar', () => {
    const forged = request({ 'data.id': '55', type: 'payment' }, { type: 'payment', user_id: 7 }, {});
    expect(['forged', 'invalid']).toContain(provider.readNotification(forged).kind);
    expect(provider.readNotification(request({}, {}, {})).kind).not.toBe('payment');
  });

  it('si declara avisos, reconoce el propio y rechaza el alterado', () => {
    expect(Boolean(harness.notification)).toBe(provider.capabilities.notifications);
    if (!harness.notification) return;
    const { valid, tampered, resourceId, accountId } = harness.notification;
    expect(provider.readNotification(valid)).toMatchObject({ kind: 'payment', resourceId, accountId });
    expect(provider.readNotification(valid)).toEqual(provider.readNotification(valid));
    expect(provider.readNotification(tampered).kind).toBe('forged');
  });

  it('avisa que el acceso fue rechazado', async () => {
    if (!harness.remote) return;
    await expect(harness.build(401).getPayment('A', '55', context)).rejects.toBeInstanceOf(ProviderAuthError);
  });
});

describe('registro de proveedores', () => {
  it('las identidades no se repiten', () => {
    for (const key of ['id', 'referencePrefix', 'webhookSlug'] as const) {
      expect(new Set(KNOWN_PROVIDERS.map((p) => p[key])).size).toBe(KNOWN_PROVIDERS.length);
    }
  });

  it('el simulado solo existe en desarrollo, test y modo demo', () => {
    const ids = (env: NodeJS.ProcessEnv) =>
      createPaymentProviders({ ...mpEnv, PAYMENTS_PROVIDER: 'fake', ...env }, 'https://f.test').map((p) => p.id);
    for (const NODE_ENV of ['production', ' Production ', 'staging', 'stagin', undefined]) {
      expect(ids({ NODE_ENV }), String(NODE_ENV)).toEqual([]);
    }
    expect(ids({ NODE_ENV: 'production', MAIL_TRANSPORT: 'outbox' })).toEqual([]);
    for (const env of [{ NODE_ENV: 'development' }, { NODE_ENV: 'test' }, { NODE_ENV: 'staging', MAIL_TRANSPORT: 'outbox' }]) {
      expect(ids(env)).toEqual(['simulated']);
    }
  });

  it('el simulado reemplaza a todos y sin credenciales no hay ninguno', () => {
    expect(createPaymentProviders({ ...mpEnv, NODE_ENV: 'test', PAYMENTS_PROVIDER: 'fake' }, 'https://f.test').map((p) => p.id))
      .toEqual(['simulated']);
    expect(createPaymentProviders(mpEnv, 'https://f.test').map((p) => p.id)).toEqual(['mercado_pago']);
    expect(createPaymentProviders({}, 'https://f.test')).toEqual([]);
  });
});
