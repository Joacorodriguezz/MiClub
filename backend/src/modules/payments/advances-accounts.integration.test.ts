import { randomBytes, randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import type { Services } from '../../config/services';
import { createCrypto } from '../../infrastructure/crypto/crypto';
import { withTenant } from '../../infrastructure/database/tenant';
import { drainJobs } from '../../infrastructure/jobs/queue';
import type { PaymentProvider, ProviderPayment } from '../../infrastructure/payments/provider';
import { createJobHandlers } from '../../jobs';
import { parseDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { adminClient, apiAs, createTokens, createUser, deleteOrganizations, runtimeClient, testDni, type TestUser } from '../../testing/helpers';
import { createBillingPeriod, issueBillingPeriod } from '../finance/billing-periods.service';
import { previewFees } from '../finance/fees.service';
import { reconcile } from './reconcile.service';

/**
 * Adelantos con cambio de cuenta de cobro: la plata se sigue en cada paso. Billetera de prueba cuyos pagos son por
 * cuenta, como en un proveedor real.
 */
const db = adminClient();
const client = runtimeClient();
const crypto = createCrypto(randomBytes(32).toString('base64'))!;
const payments = new Map<string, Map<string, ProviderPayment>>();
let nextAccount = '';
const of = (account: string) => payments.get(account) ?? payments.set(account, new Map()).get(account)!;
const tokens = (providerUserId: string) => ({
  providerUserId, accessToken: 'ACCESS', refreshToken: null, expiresAt: new Date(Date.now() + 86400_000),
});
const wallet: PaymentProvider = {
  id: 'test_wallet', displayName: 'Billetera de prueba', referencePrefix: 'tw', webhookSlug: 'test-wallet',
  capabilities: { notifications: true, reconciliation: true },
  refreshBeforeMs: 60_000,
  authorizationUrl: (state) => `https://wallet.test/auth?state=${encodeURIComponent(state)}`,
  exchangeCode: async () => tokens(nextAccount),
  refresh: async () => { throw new Error('no se usa'); },
  createCheckout: async (_token, { intentId }) => ({ id: `w-${intentId}`, url: `https://wallet.test/pay/${intentId}` }),
  getPayment: async (_token, id, { accountId }) => of(accountId).get(id) ?? null,
  listPayments: async (_token, _since, { accountId }) => [...of(accountId).values()],
  readNotification: ({ body }) => ({
    kind: 'payment', topic: 'order', accountId: String(body.account), resourceId: String(body.id),
    eventKey: `${String(body.id)}:${String(body.status)}`,
  }),
};
const services: Services = {
  client, crypto, payments: wallet, ai: null, frontendUrl: 'https://miclub.test', wakeWorker: () => undefined,
};

let app: Express;
let keys: Awaited<ReturnType<typeof createTokens>>;
const orgIds: string[] = [];
const users: TestUser[] = [];
const [year, month] = todayInArgentina().split('-').map(Number) as [number, number];
const PRICE = 10_000;
const DEBT = 5_000;
const T = { timeout: 60_000 };

/* eslint-disable @typescript-eslint/no-explicit-any */
async function ok(pending: PromiseLike<{ status: number; body: any }>, status = 200): Promise<any> {
  const res = await pending;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

let events = 0;
/** Un aviso nuevo cada vez: el mismo pago puede avisar varias veces. */
const notify = async (account: string, id: string) => {
  events += 1;
  await ok(request(app).post('/api/v1/webhooks/test-wallet').send({ account, id, status: events }));
  await drainJobs(client, createJobHandlers(services));
};
const pay = (
  account: string, id: string, intent: { id: string }, amountCents: number,
  status: ProviderPayment['status'] = 'APPROVED', refundedCents = 0,
) => of(account).set(id, {
  id, status, amountCents: BigInt(amountCents), refundedCents: BigInt(refundedCents), currency: 'ARS', paidAt: new Date(),
  externalReference: intent.id,
});

/** Una socia que debe `DEBT` y paga desde su link la deuda más la cuota del mes adelantada, con la cuenta A. */
async function scenario() {
  const [a, b] = [`a-${randomUUID()}`, `b-${randomUUID()}`];
  const owner = await createUser(keys, 'cambio');
  users.push(owner);
  const id = (await ok(apiAs(app, owner).post('/organizations', { name: 'Cambio' }), 201)).id as string;
  orgIds.push(id);
  const api = apiAs(app, owner, id);
  const { id: categoryId } = await ok(api.post('/categories', { name: 'Activo', amountCents: PRICE }), 201);
  const { id: accountId } = await ok(api.post('/accounts', {
    people: [{ firstName: 'Ana', lastName: 'Cambio', categoryId, dni: testDni() }],
  }), 201);
  await ok(api.post(`/accounts/${accountId}/charges`, { type: 'REGISTRATION', concept: 'Inscripción', amountCents: DEBT, dueDate: '2026-08-20' }), 201);
  const connect = async (next: string) => {
    nextAccount = next;
    const { url } = await ok(api.post('/payment-methods/test_wallet/connect?confirm=true'));
    await ok(api.post('/payment-methods/callback?confirm=true', { code: 'c', state: new URL(url).searchParams.get('state') }));
    await drainJobs(client, createJobHandlers(services));
  };
  await connect(a);
  const { messages } = await ok(api.post('/collection-messages', {}));
  const token = messages[0].link.split('/').at(-1) as string;
  const open = await ok(request(app).get(`/api/v1/public/pay/${token}`));
  const ref = open.advanceOptions.find((o: { month: number }) => o.month === month).ref as string;
  const { url } = await ok(request(app).post(`/api/v1/public/pay/${token}/checkout`).send({ advance: [ref] }));
  const intent = await db.paymentIntent.findFirstOrThrow({ where: { id: (url as string).split('/').at(-1)! } });
  expect(intent).toMatchObject({ amountCents: BigInt(DEBT + PRICE), providerUserId: a });
  // El club cambia de cuenta con el cobro abierto.
  await connect(b);

  const money = async () => {
    const s = await ok(api.get(`/accounts/${accountId}/statement`));
    return {
      debt: Number(s.totals.debtCents), credit: Number(s.totals.creditCents), reserved: Number(s.totals.advanceCents),
      advances: (s.advances as { status: string }[]).map((x) => x.status),
    };
  };
  const issue = () => withTenant(id, async (tx) => {
    const period = await createBillingPeriod(tx, id, {
      year, month, dueDate: parseDateOnly(`${year}-${String(month).padStart(2, '0')}-10`, 'fecha'),
    });
    const { items } = await previewFees(tx, id, period.id);
    await issueBillingPeriod(tx, id, period.id, items, null);
  }, client, { timeoutMs: 30_000 });
  const payment = (externalId: string) => db.payment.findFirstOrThrow({ where: { organizationId: id, externalReference: `tw:${externalId}` } });
  const receipt = async (externalId: string) => ok(api.get(`/payments/${(await payment(externalId)).id}/receipt`));
  const reviews = async () => (await ok(api.get('/payments/review'))).excess;
  const count = () => db.payment.count({ where: { organizationId: id } });
  return { id, a, b, token, intent, money, issue, payment, receipt, reviews, count };
}

beforeAll(async () => {
  keys = await createTokens();
  app = createApp({ auth: { runtimeClient: client, keys: keys.keys }, services });
});

afterAll(async () => {
  await deleteOrganizations(db, orgIds);
  await db.user.deleteMany({ where: { authUserId: { in: users.map((u) => u.authUserId) } } });
  await Promise.all([db.$disconnect(), client.$disconnect()]);
});

describe('adelanto pagado en línea con cambio de cuenta', () => {
  it('aviso tardío y repetido, mismo link dos veces, devoluciones, conciliación, emisión y recibo', T, async () => {
    const s = await scenario();
    const [first, second] = [randomUUID(), randomUUID()];
    expect(await s.money()).toEqual({ debt: DEBT, credit: 0, reserved: 0, advances: [] });

    // El aviso de la cuenta anterior llega después del cambio.
    pay(s.a, first, s.intent, DEBT + PRICE);
    await notify(s.a, first);
    const paid = { debt: 0, credit: PRICE, reserved: PRICE, advances: ['PENDING'] };
    expect(await s.money()).toEqual(paid);
    await notify(s.a, first);
    expect(await s.money()).toEqual(paid);
    expect(await s.count()).toBe(1);

    // El mismo link pagado otra vez: entra la plata, no se reserva de nuevo el mes y queda para revisar.
    pay(s.a, second, s.intent, DEBT + PRICE);
    await notify(s.a, second);
    expect(await s.money()).toEqual({ ...paid, credit: PRICE + DEBT + PRICE });
    expect(await s.reviews()).toMatchObject([{ reason: 'ONLINE_EXCESS', excessCents: DEBT + PRICE, shortCents: 0, refundedCents: 0 }]);

    // Devolución parcial del repetido, avisada dos veces.
    pay(s.a, second, s.intent, DEBT + PRICE, 'APPROVED', 4_000);
    await notify(s.a, second);
    await notify(s.a, second);
    expect(await s.money()).toEqual({ ...paid, credit: PRICE + DEBT + PRICE - 4_000 });
    expect(await s.reviews()).toMatchObject([{ excessCents: DEBT + PRICE - 4_000, refundedCents: 4_000 }]);

    // Y después total: queda solo el primer pago.
    pay(s.a, second, s.intent, DEBT + PRICE, 'REVERSED');
    await notify(s.a, second);
    expect(await s.money()).toEqual(paid);
    expect(await s.reviews()).toEqual([]);

    await reconcile(services, s.id);
    await reconcile(services, s.id);
    expect(await s.money()).toEqual(paid);
    expect(await s.count()).toBe(2);

    await s.issue();
    expect(await s.money()).toEqual({ debt: 0, credit: 0, reserved: 0, advances: ['APPLIED'] });
    const receipt = await s.receipt(first);
    expect(receipt).toMatchObject({ amountCents: DEBT + PRICE, refundedCents: 0, creditCents: 0, reversal: null });
    expect(receipt.applied.map((l: { amountCents: number }) => Number(l.amountCents)).sort()).toEqual([DEBT, PRICE].sort());
    expect(await s.receipt(second)).toMatchObject({ creditCents: 0 });
  });

  it('devolución parcial del pago del adelanto: se libera, lo devuelto no paga el mes; total: vuelve la deuda', T, async () => {
    const s = await scenario();
    const id = randomUUID();
    pay(s.a, id, s.intent, DEBT + PRICE);
    await notify(s.a, id);
    pay(s.a, id, s.intent, DEBT + PRICE, 'APPROVED', 4_000);
    await reconcile(services, s.id);
    expect(await s.money()).toEqual({ debt: 0, credit: PRICE - 4_000, reserved: 0, advances: ['RELEASED'] });
    expect(await s.reviews()).toMatchObject([{ reason: 'PARTIAL_REFUND', excessCents: PRICE - 4_000, refundedCents: 4_000 }]);

    await s.issue();
    expect(await s.money()).toEqual({ debt: 4_000, credit: 0, reserved: 0, advances: ['RELEASED'] });
    expect(await s.receipt(id)).toMatchObject({ refundedCents: 4_000, creditCents: 0 });

    pay(s.a, id, s.intent, DEBT + PRICE, 'REVERSED');
    await notify(s.a, id);
    expect(await s.money()).toEqual({ debt: DEBT + PRICE, credit: 0, reserved: 0, advances: [] });
    expect(await s.count()).toBe(1);
  });
});
