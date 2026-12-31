import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import type { Services } from '../../config/services';
import { createCrypto } from '../../infrastructure/crypto/crypto';
import { withTenant } from '../../infrastructure/database/tenant';
import { drainJobs } from '../../infrastructure/jobs/queue';
import { createMercadoPago } from '../../infrastructure/payments/mercadopago';
import { type PaymentProvider, ProviderAuthError, type ProviderPayment } from '../../infrastructure/payments/provider';
import { createJobHandlers } from '../../jobs';
import { adminClient, apiAs, createTokens, createUser, deleteOrganizations, runtimeClient, testDni, type TestUser } from '../../testing/helpers';
import { reconcile } from './reconcile.service';
import { startCheckout } from './checkout.service';

/**
 * Cambio de medio de cobro (ADR 0003) con dos proveedores: Mercado Pago (adaptador real, sin red)
 * y una billetera que solo existe acá. Sumarla no requiere tocar rutas ni ledger.
 * Los `it` corren en orden y comparten el estado de los dos clubes.
 */
const db = adminClient();
const client = runtimeClient();
const SECRET = 'secreto-de-prueba';
const hmac = (text: string) => createHmac('sha256', SECRET).update(text).digest('hex');

// --- Mercado Pago sin red: `remoteMp` es lo que su API respondería. ---
const remoteMp = new Map<string, Record<string, unknown>>();
const mpAccounts: Record<string, string> = {};
const mpUser = () => mpAccounts.next!;
const mpFetch: typeof fetch = async (url, init) => {
  const { pathname } = new URL(String(url));
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (pathname === '/oauth/token') return json({ access_token: 'MP-ACCESS', refresh_token: 'MP-REFRESH', user_id: mpUser(), expires_in: 15_552_000 });
  if (pathname === '/checkout/preferences') {
    const id = JSON.parse(String(init?.body)).external_reference as string;
    return json({ id: `pref-${id}`, init_point: `https://mp.test/pay/${id}` }, 201);
  }
  if (pathname === '/v1/payments/search') return json({ results: [...remoteMp.values()] });
  const found = remoteMp.get(pathname.split('/').at(-1)!);
  return found ? json(found) : json({}, 404);
};
const mercadoPago = createMercadoPago(
  { MP_CLIENT_ID: '1', MP_CLIENT_SECRET: 's', MP_WEBHOOK_SECRET: SECRET, PUBLIC_API_URL: 'https://api.test' },
  'https://miclub.test/mercado-pago/conectar', mpFetch,
)!;

// --- Otra billetera: avisa con la cuenta y la firma en la query. ---
const remoteWallet = new Map<string, ProviderPayment>();
const walletAccounts: Record<string, string> = {};
const revokedAccounts = new Set<string>();
const usedCodes = new Set<string>();
const walletTokens = () => ({
  providerUserId: walletAccounts.next!, accessToken: 'WALLET-ACCESS', refreshToken: null, expiresAt: new Date(Date.now() + 86400_000),
});
const wallet: PaymentProvider = {
  id: 'test_wallet', displayName: 'Billetera de prueba', referencePrefix: 'tw', webhookSlug: 'test-wallet',
  capabilities: { notifications: true, reconciliation: true },
  refreshBeforeMs: 60_000,
  authorizationUrl: (state) => `https://wallet.test/auth?state=${encodeURIComponent(state)}`,
  // Como en OAuth, un código `once-…` sirve una sola vez.
  exchangeCode: async (code) => {
    if (usedCodes.has(code)) throw new ProviderAuthError('código usado');
    if (code.startsWith('once-')) usedCodes.add(code);
    return walletTokens();
  },
  refresh: async () => {
    throw new ProviderAuthError('revocado');
  },
  createCheckout: async (_token, { intentId }) => ({ id: `w-${intentId}`, url: `https://wallet.test/pay/${intentId}` }),
  getPayment: async (_token, id, { accountId: user }) => {
    if (revokedAccounts.has(user)) throw new ProviderAuthError('revocado');
    return remoteWallet.get(id) ?? null;
  },
  listPayments: async () => [...remoteWallet.values()],
  readNotification: ({ query, body }) => {
    const account = String(query.account ?? '');
    if (query.sig !== hmac(account)) return { kind: 'forged' };
    const resourceId = String(body.uuid);
    return { kind: 'payment', topic: 'order', accountId: account, resourceId, eventKey: `${resourceId}:${String(body.status)}` };
  },
};

let app: Express;
let services: Services;
let ownerA: TestUser;
let ownerB: TestUser;
let admin: TestUser;
let orgA: string;
let orgB: string;
let clubA: ReturnType<typeof apiAs>;
let clubB: ReturnType<typeof apiAs>;
let accountA: string;
let token: string;
let mpIntent: string;
let walletIntent: string;
let mpUserA: string;
let walletUserA: string;
let walletUserB: string;
const runJobs = () => drainJobs(client, createJobHandlers(services));

/* eslint-disable @typescript-eslint/no-explicit-any */
async function ok<T extends { status: number; body: any }>(pending: PromiseLike<T>, status = 200): Promise<any> {
  const res = await pending;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const notifyMp = (id: string, user: string, event = 'payment.updated', secret = SECRET) => {
  const signature = createHmac('sha256', secret).update(`id:${id};request-id:r;ts:1;`).digest('hex');
  return request(app).post(`/api/v1/webhooks/mercado-pago?data.id=${id}&type=payment`)
    .set('x-signature', `ts=1,v1=${signature}`).set('x-request-id', 'r')
    .send({ id: `${id}-${event}`, type: 'payment', action: event, user_id: user, data: { id } });
};
const notifyWallet = (uuid: string, account: string, status = 'APPROVED', sig = hmac(account)) =>
  request(app).post(`/api/v1/webhooks/test-wallet?account=${account}&sig=${sig}`).send({ uuid, status });

const mpRemote = (id: string, intent: string, amount: number, status = 'approved') => remoteMp.set(id, {
  id, status, transaction_amount: amount, currency_id: 'ARS', date_approved: new Date().toISOString(), external_reference: intent,
});
const walletRemote = (id: string, intent: string, amountCents: bigint, status: ProviderPayment['status'] = 'APPROVED') =>
  remoteWallet.set(id, { id, status, amountCents, refundedCents: 0n, currency: 'ARS', paidAt: new Date(), approvedAt: new Date(), externalReference: intent });

async function connect(club: ReturnType<typeof apiAs>, provider: 'mercado_pago' | 'test_wallet', accounts: Record<string, string>, user: string) {
  accounts.next = user;
  const { url } = await ok(club.post(`/payment-methods/${provider}/connect?confirm=true`));
  const state = new URL(url).searchParams.get('state')!;
  await ok(club.post('/payment-methods/callback', { code: 'c', state }));
}

async function debtAccount(club: ReturnType<typeof apiAs>, lastName: string): Promise<string> {
  const { id: categoryId } = await ok(club.post('/categories', { name: 'Activo', amountCents: 100 }), 201);
  const { id } = await ok(club.post('/accounts', { people: [{ firstName: 'Ana', lastName, categoryId, dni: testDni() }] }), 201);
  await ok(club.post(`/accounts/${id}/charges`, { type: 'REGISTRATION', concept: 'Matrícula', amountCents: 100_000, dueDate: '2026-08-20' }), 201);
  return id;
}

const debt = async () => (await ok(clubA.get(`/accounts/${accountA}/statement`))).totals;
const appPayments = () => db.payment.findMany({
  where: { organizationId: orgA, method: { in: ['MERCADO_PAGO', 'ONLINE'] } }, orderBy: { createdAt: 'asc' },
});
const pay = async (cents: number) => {
  const { url } = await ok(request(app).post(`/api/v1/public/pay/${token}/checkout`).send({}));
  const intent = await db.paymentIntent.findFirstOrThrow({ where: { id: url.split('/').at(-1) } });
  expect(Number(intent.amountCents)).toBe(cents);
  return intent;
};

beforeAll(async () => {
  const tokens = await createTokens();
  [ownerA, ownerB, admin] = [await createUser(tokens, 'medios-a'), await createUser(tokens, 'medios-b'), await createUser(tokens, 'medios-adm')];
  services = {
    client, crypto: createCrypto(randomBytes(32).toString('base64')), payments: mercadoPago, otherPayments: [wallet], ai: null,
    frontendUrl: 'https://miclub.test', wakeWorker: () => undefined,
  };
  app = createApp({ auth: { runtimeClient: client, keys: tokens.keys }, services });
  orgA = (await ok(apiAs(app, ownerA).post('/organizations', { name: 'Medios A' }), 201)).id;
  orgB = (await ok(apiAs(app, ownerB).post('/organizations', { name: 'Medios B' }), 201)).id;
  [clubA, clubB] = [apiAs(app, ownerA, orgA), apiAs(app, ownerB, orgB)];
  await ok(apiAs(app, admin).get('/me/organizations'));
  await ok(clubA.post('/members', { email: admin.email }), 201);
  accountA = await debtAccount(clubA, 'Uno');
  await debtAccount(clubB, 'Dos');
  const { messages } = await ok(clubA.post('/collection-messages', { accountIds: [accountA] }));
  token = messages[0].link.split('/').at(-1);
  mpUserA = `${Date.now()}1`;
  walletUserA = `wa-${randomUUID()}`;
  walletUserB = `wb-${randomUUID()}`;
});

afterAll(async () => {
  await deleteOrganizations(db, [orgA, orgB].filter(Boolean));
  await db.user.deleteMany({ where: { authUserId: { in: [ownerA, ownerB, admin].map((u) => u.authUserId) } } });
  await Promise.all([db.$disconnect(), client.$disconnect()]);
});

describe('medio de cobro activo', () => {
  it('el dueño ve qué puede conectar; los demás no cambian nada', async () => {
    const { methods } = await ok(clubA.get('/payment-methods'));
    expect(methods.map((m: { id: string; status: string }) => [m.id, m.status]))
      .toEqual([['mercado_pago', 'NOT_CONNECTED'], ['test_wallet', 'NOT_CONNECTED']]);
    expect((await ok(clubA.get('/payment-methods/active'))).paymentMethod).toBeNull();
    expect((await ok(request(app).get(`/api/v1/public/pay/${token}`)))).toMatchObject({ canPayOnline: false, paymentMethod: null });
    const asAdmin = apiAs(app, admin, orgA);
    await ok(asAdmin.get('/payment-methods/active'));
    await ok(asAdmin.get('/payment-methods'), 403);
    await ok(asAdmin.post('/payment-methods/test_wallet/connect'), 403);
    await ok(asAdmin.put('/payment-methods/active', { provider: 'test_wallet' }), 403);
    await ok(asAdmin.delete('/payment-methods/test_wallet'), 403);
    await ok(clubA.post('/payment-methods/otra/connect'), 404);
    await ok(clubA.put('/payment-methods/active', { provider: 'test_wallet' }), 409);
  });

  it('empieza con Mercado Pago y deja un cobro en curso', async () => {
    await connect(clubA, 'mercado_pago', mpAccounts, mpUserA);
    expect((await ok(request(app).get(`/api/v1/public/pay/${token}`))).paymentMethod)
      .toEqual({ id: 'mercado_pago', name: 'Mercado Pago', ready: true });
    mpIntent = (await pay(100_000)).id;
  });

  it('cambia de billetera sin perder la conexión anterior ni reusar su link', async () => {
    await connect(clubA, 'test_wallet', walletAccounts, walletUserA);
    const { methods } = await ok(clubA.get('/payment-methods'));
    expect(methods).toMatchObject([
      { id: 'mercado_pago', status: 'CONNECTED', active: false, ready: false },
      { id: 'test_wallet', status: 'CONNECTED', active: true, ready: true },
    ]);
    expect(JSON.stringify(methods)).not.toMatch(/ACCESS|REFRESH|accessToken|providerUserId/);
    const rows = await db.paymentIntegration.findMany({ where: { organizationId: orgA } });
    expect(JSON.stringify(rows)).not.toMatch(/ACCESS|REFRESH/);
    const intent = await pay(100_000);
    expect(intent).toMatchObject({ provider: 'test_wallet' });
    expect(intent.checkoutUrl).toMatch(/^https:\/\/wallet\.test/);
    walletIntent = intent.id;
  });

  it('rechaza avisos falsificados sin guardar nada', async () => {
    walletRemote('900', walletIntent, 40_000n);
    await ok(notifyWallet('900', walletUserA, 'APPROVED', 'x'), 401);
    await ok(notifyMp('900', mpUserA, 'payment.created', 'otro'), 401);
    await ok(request(app).post('/api/v1/webhooks/desconocido').send({}), 404);
    expect(await db.webhookEvent.count({ where: { organizationId: orgA } })).toBe(0);
    remoteWallet.delete('900');
  });

  it('procesa el aviso tardío del medio anterior, una sola vez aunque llegue repetido', async () => {
    mpRemote('1', mpIntent, 400);
    for (let i = 0; i < 4; i += 1) await ok(notifyMp('1', mpUserA));
    await ok(notifyMp('1', mpUserA, 'payment.created'));
    await runJobs();
    expect(await appPayments()).toMatchObject([{ method: 'MERCADO_PAGO', provider: 'mercado_pago', externalReference: 'mp:1' }]);
    expect(await debt()).toMatchObject({ debtCents: 60_000 });
  });

  it('el mismo id externo en otro proveedor es otro pago', async () => {
    walletRemote('1', walletIntent, 10_000n);
    for (let i = 0; i < 3; i += 1) await ok(notifyWallet('1', walletUserA));
    await runJobs();
    expect((await appPayments()).map((p) => [p.method, p.provider, p.externalReference]))
      .toEqual([['MERCADO_PAGO', 'mercado_pago', 'mp:1'], ['ONLINE', 'test_wallet', 'tw:1']]);
    expect(await debt()).toMatchObject({ debtCents: 50_000 });
    const statement = await ok(clubA.get(`/accounts/${accountA}/statement`));
    expect(statement.payments.map((p: { providerName: string }) => p.providerName).sort())
      .toEqual(['Mercado Pago', 'test_wallet']);
    const receipt = await ok(clubA.get(`/payments/${statement.payments.find((p: { provider: string }) => p.provider === 'test_wallet').id}/receipt`));
    expect(receipt).toMatchObject({ method: 'ONLINE', provider: 'test_wallet' });
  });

  it('un cobro de la app no se revierte a mano, ni por la API ni en la base', async () => {
    const online = (await appPayments()).find((p) => p.method === 'ONLINE')!;
    await ok(clubA.post(`/accounts/${accountA}/payments/${online.id}/reversal`, { reason: 'x' }), 409);
    const user = await db.user.findFirstOrThrow({ where: { authUserId: ownerA.authUserId } });
    await expect(withTenant(orgA, (tx) => tx.paymentReversal.create({
      data: { organizationId: orgA, paymentId: online.id, userId: user.id, reason: 'x' },
    }), client)).rejects.toThrow(/pago manual/);
  });

  it('avisos desordenados: manda lo que responde la consulta, no el aviso', async () => {
    // El aviso llega antes de que la API muestre el pago: se reintenta, no se inventa.
    await ok(notifyWallet('2', walletUserA));
    await runJobs();
    expect(await appPayments()).toHaveLength(2);
    // La devolución se conoce antes que el aviso de aprobación: no queda nada acreditado.
    walletRemote('3', walletIntent, 10_000n, 'REVERSED');
    await ok(notifyWallet('3', walletUserA, 'REFUNDED'));
    await ok(notifyWallet('3', walletUserA, 'APPROVED'));
    await runJobs();
    expect(await appPayments()).toHaveLength(2);
    // Un aviso viejo de «rechazado» sobre un pago aprobado no lo revierte.
    await ok(notifyWallet('1', walletUserA, 'REJECTED'));
    await runJobs();
    expect(await debt()).toMatchObject({ debtCents: 50_000 });
  });

  it('un aviso o un pago de otro club no toca a este', async () => {
    await connect(clubB, 'test_wallet', walletAccounts, walletUserB);
    // La cuenta de B no puede ser la de A.
    walletAccounts.next = walletUserA;
    const { url } = await ok(clubB.post('/payment-methods/test_wallet/connect'));
    await ok(clubB.post('/payment-methods/callback', { code: 'c', state: new URL(url).searchParams.get('state')! }), 409);
    // El state de A no sirve en B.
    const mine = await ok(clubA.post('/payment-methods/test_wallet/connect'));
    await ok(clubB.post('/payment-methods/callback', { code: 'c', state: new URL(mine.url).searchParams.get('state')! }), 400);
    // Un pago en la cuenta de B que nombra la intención de A.
    walletRemote('4', walletIntent, 50_000n);
    await ok(notifyWallet('4', walletUserB));
    await runJobs();
    expect(await appPayments()).toHaveLength(2);
    expect(await db.payment.count({ where: { organizationId: orgB } })).toBe(0);
    expect(await db.webhookEvent.findFirstOrThrow({ where: { organizationId: orgB, resourceId: '4' } }))
      .toMatchObject({ outcome: 'unknown-reference', provider: 'test_wallet' });
    remoteWallet.delete('4');
    // Mercado Pago no puede acreditar la intención creada con la billetera.
    mpRemote('5', walletIntent, 500);
    await ok(notifyMp('5', mpUserA));
    await runJobs();
    expect(await appPayments()).toHaveLength(2);
    remoteMp.delete('5');
  });

  it('el aislamiento de las conexiones lo hace la base', async () => {
    const seen = await withTenant(orgB, (tx) => tx.paymentIntegration.findMany(), client);
    expect(seen.map((r) => r.organizationId)).toEqual([orgB]);
    const lookup = async (provider: string, account: string) => (await client.$queryRaw<{ id: string | null }[]>`
      SELECT app_organization_by_provider_account(${provider}, ${account}) AS id`)[0]!.id;
    expect(await lookup('test_wallet', walletUserA)).toBe(orgA);
    expect(await lookup('mercado_pago', walletUserA)).toBeNull();
    await expect(withTenant(orgB, (tx) => tx.paymentIntegration.create({
      data: {
        organizationId: orgA, provider: 'x1', providerUserId: 'x', accessTokenEnc: 'x', tokenExpiresAt: new Date(),
        connectedByUserId: randomUUID(),
      },
    }), client)).rejects.toThrow();
  });

  it('la reconciliación también consulta el medio que ya no está activo', async () => {
    mpRemote('6', mpIntent, 100);
    await reconcile(services, orgA);
    expect((await appPayments()).map((p) => p.externalReference)).toEqual(['mp:1', 'tw:1', 'mp:6']);
    const { methods } = await ok(clubA.get('/payment-methods'));
    expect(methods[0].lastReconciliation).toMatchObject({ createdCount: 1 });
    expect(methods[1].lastReconciliation).toMatchObject({ createdCount: 0 });
  });

  it('un «aprobado» viejo después de «devuelto» no vuelve a acreditar', async () => {
    const before = (await appPayments()).length;
    walletRemote('8', walletIntent, 10_000n, 'REVERSED');
    await ok(notifyWallet('8', walletUserA, 'REFUNDED'));
    await runJobs();
    walletRemote('8', walletIntent, 10_000n, 'APPROVED');
    await ok(notifyWallet('8', walletUserA, 'APPROVED'));
    await runJobs();
    await reconcile(services, orgA);
    expect(await appPayments()).toHaveLength(before);
    const { methods } = await ok(clubA.get('/payment-methods'));
    expect(methods[1].lastReconciliation.discrepancies.map((d: { reference: string }) => d.reference)).toContain('8');
    remoteWallet.delete('8');
  });

  it('cambiar de cuenta en el mismo proveedor no reutiliza el checkout anterior', async () => {
    await connect(clubB, 'test_wallet', walletAccounts, walletUserB);
    const { messages } = await ok(clubB.post('/collection-messages', {}));
    const linkB = messages[0].link.split('/').at(-1);
    const start = async () => (await ok(request(app).post(`/api/v1/public/pay/${linkB}/checkout`).send({}))).url as string;
    const first = await start();
    // Reconectar la misma cuenta sí lo reutiliza.
    await connect(clubB, 'test_wallet', walletAccounts, walletUserB);
    expect(await start()).toBe(first);
    walletUserB = `wb2-${randomUUID()}`;
    await connect(clubB, 'test_wallet', walletAccounts, walletUserB);
    expect(await start()).not.toBe(first);
  });

  it('si el proveedor rechaza el acceso, el aviso se guarda y se acredita al reconectar', async () => {
    const before = (await appPayments()).length;
    // Lo pendiente de pruebas anteriores (repetidos de la misma intención, avisos sin pago) se da por revisado.
    const reviewPending = () => db.webhookEvent.updateMany({
      where: { organizationId: orgA, processedAt: null }, data: { processedAt: new Date() },
    });
    await reviewPending();
    walletRemote('9', walletIntent, 10_000n);
    revokedAccounts.add(walletUserA);
    await ok(notifyWallet('9', walletUserA));
    await runJobs();
    // Otro aviso con la conexión ya marcada: también se guarda.
    walletRemote('10', walletIntent, 5_000n);
    await ok(notifyWallet('10', walletUserA));
    await runJobs();
    expect(await appPayments()).toHaveLength(before);
    // El dueño se entera aunque el medio ya no sea el activo.
    await ok(clubA.put('/payment-methods/active', { provider: 'mercado_pago' }));
    expect((await ok(clubA.get('/payment-methods'))).methods[1])
      .toMatchObject({ status: 'REVOKED', active: false, reconnectRequired: true, pendingNotices: 2 });
    revokedAccounts.delete(walletUserA);
    await connect(clubA, 'test_wallet', walletAccounts, walletUserA);
    await runJobs();
    expect(await appPayments()).toHaveLength(before + 2);
    await reviewPending();
    expect((await ok(clubA.get('/payment-methods'))).methods[1])
      .toMatchObject({ status: 'CONNECTED', reconnectRequired: false, pendingNotices: 0 });
  });

  it('desconectar con cobros abiertos pide confirmación, y los pagos históricos no se tocan', async () => {
    await ok(clubA.put('/payment-methods/active', { provider: 'mercado_pago' }));
    expect((await ok(clubA.get('/payment-methods/active'))).paymentMethod).toMatchObject({ id: 'mercado_pago', ready: true });
    await db.paymentIntent.create({
      data: {
        organizationId: orgA, accountId: accountA, chargeIds: [], amountCents: 100n, provider: 'test_wallet',
        providerUserId: walletUserA, checkoutUrl: 'https://wallet.test/abierto', expiresAt: new Date(Date.now() + 3600_000),
      },
    });
    const open = (await ok(clubA.get('/payment-methods'))).methods[1].openCheckouts as number;
    expect(open).toBeGreaterThan(0);
    expect(await ok(clubA.delete('/payment-methods/test_wallet'), 409)).toMatchObject({ openCheckouts: open });
    expect((await ok(clubA.get('/payment-methods'))).methods[1].status).toBe('CONNECTED');
    const count = (await appPayments()).length;
    await ok(clubA.delete('/payment-methods/test_wallet?confirm=true'));
    expect((await ok(clubA.get('/payment-methods'))).methods[1])
      .toMatchObject({ status: 'REVOKED', active: false, reconnectRequired: false });
    expect(await appPayments()).toHaveLength(count);
    // Desconectado a propósito con cobros abiertos: el aviso se guarda y se ve, pero no se usa la cuenta.
    walletRemote('7', walletIntent, 10_000n);
    await ok(notifyWallet('7', walletUserA));
    await runJobs();
    expect(await appPayments()).toHaveLength(count);
    expect((await ok(clubA.get('/payment-methods'))).methods[1]).toMatchObject({ pendingNotices: 1, reconnectRequired: false });
    remoteWallet.delete('7');
    // La ruta anterior pide lo mismo.
    await db.paymentIntent.create({
      data: {
        organizationId: orgA, accountId: accountA, chargeIds: [], amountCents: 100n, providerUserId: mpUserA,
        checkoutUrl: 'https://mp.test/abierto', expiresAt: new Date(Date.now() + 3600_000),
      },
    });
    expect((await ok(clubA.get('/mercado-pago'))).openCheckouts).toBeGreaterThan(0);
    await ok(clubA.post('/mercado-pago/connect'), 409);
    await ok(clubA.delete('/mercado-pago'), 409);
    await ok(clubA.delete('/mercado-pago?confirm=true'));
    expect((await ok(request(app).get(`/api/v1/public/pay/${token}`)))).toMatchObject({
      canPayOnline: false, paymentMethod: { id: 'mercado_pago', ready: false },
    });
    await ok(request(app).post(`/api/v1/public/pay/${token}/checkout`).send({}), 409);
    expect(await db.payment.count({ where: { organizationId: orgB } })).toBe(0);
  });

  it('la auditoría guarda el valor anterior y el nuevo, sin credenciales', async () => {
    const logs = await db.auditLog.findMany({
      where: { organizationId: orgA, entity: 'payment_integration' }, orderBy: { createdAt: 'asc' },
    });
    const last = (action: string) => logs.filter((l) => l.action === action).at(-1)!;
    expect(last('connect')).toMatchObject({
      before: { active: { provider: 'mercado_pago', providerUserId: mpUserA }, account: walletUserA },
      after: { active: { provider: 'test_wallet', providerUserId: walletUserA }, account: walletUserA },
    });
    expect(last('activate')).toMatchObject({
      before: { provider: 'test_wallet', providerUserId: walletUserA },
      after: { provider: 'mercado_pago', providerUserId: mpUserA },
    });
    expect(last('disconnect')).toMatchObject({
      before: { provider: 'mercado_pago', providerUserId: mpUserA, status: 'CONNECTED' },
      after: { provider: 'mercado_pago', status: 'REVOKED' },
    });
    expect(last('revoked')).toMatchObject({ userId: null, after: { provider: 'test_wallet', status: 'REVOKED' } });
    expect(JSON.stringify(logs)).not.toMatch(/ACCESS|REFRESH|accessToken|Enc/);
  });
});

describe('cambiar de cuenta con un link ya entregado', () => {
  let linkB: string;
  let clubAccounts: { a: string; b: string; c: string };

  const paymentsB = () => db.payment.findMany({ where: { organizationId: orgB, method: 'ONLINE' } });
  const startB = async () => {
    // Sin pasar por la ruta: su límite de 10 por minuto ya lo gasta el resto del archivo.
    const { url } = await startCheckout(services, linkB, undefined);
    return db.paymentIntent.findFirstOrThrow({ where: { id: url.split('/').at(-1) } });
  };
  const walletB = async () => (await ok(clubB.get('/payment-methods'))).methods[1];
  const retired = (account: string) => db.paymentRetiredAccount.findFirst({ where: { organizationId: orgB, providerUserId: account } });
  const charge = async (concept: string, amountCents: number) => {
    const { id } = (await db.account.findFirstOrThrow({ where: { organizationId: orgB } }));
    await ok(clubB.post(`/accounts/${id}/charges`, { type: 'REGISTRATION', concept, amountCents, dueDate: '2026-08-20' }), 201);
  };
  const reconnect = (user: string) => connect(clubB, 'test_wallet', walletAccounts, user);

  beforeAll(async () => {
    clubAccounts = { a: `A-${randomUUID()}`, b: `B-${randomUUID()}`, c: `C-${randomUUID()}` };
    remoteWallet.clear();
    await db.paymentIntent.updateMany({ where: { organizationId: orgB }, data: { expiresAt: new Date(Date.now() - 90 * 24 * 3600_000) } });
    await reconnect(clubAccounts.a);
    const { messages } = await ok(clubB.post('/collection-messages', {}));
    linkB = messages[0].link.split('/').at(-1);
  });

  it('pide confirmación antes de mandar al proveedor', async () => {
    await startB();
    expect(await ok(clubB.post('/payment-methods/test_wallet/connect'), 409))
      .toMatchObject({ openCheckouts: 1, error: expect.stringContaining('cobro abierto') });
    const { url } = await ok(clubB.post('/payment-methods/test_wallet/connect?confirm=true'));
    expect(url).toContain('https://wallet.test/auth');
  });

  it('un cobro abierto entre la confirmación y la vuelta: 409 sin gastar el código, y la repetición funciona', async () => {
    walletAccounts.next = clubAccounts.a;
    const { url } = await ok(clubB.post('/payment-methods/test_wallet/connect?confirm=true'));
    const body = { code: `once-${randomUUID()}`, state: new URL(url).searchParams.get('state')! };
    // Sin cobros nuevos no se vuelve a preguntar; con uno, sí.
    await charge('Entre medio', 700);
    await startB();
    expect(await ok(clubB.post('/payment-methods/callback', body), 409)).toMatchObject({ openCheckouts: 2 });
    expect(usedCodes.has(body.code)).toBe(false);
    await ok(clubB.post('/payment-methods/callback?confirm=true', body));
    expect(usedCodes.has(body.code)).toBe(true);
    expect(await walletB()).toMatchObject({ status: 'CONNECTED' });

    const again = await ok(clubB.post('/payment-methods/test_wallet/connect?confirm=true'));
    await ok(clubB.post('/payment-methods/callback', {
      code: `once-${randomUUID()}`, state: new URL(again.url).searchParams.get('state'),
    }));
  });

  it('A, link entregado, cambio a B, pago con el link de A y vuelta a A: un solo pago acreditado', async () => {
    const intent = await startB();
    await reconnect(clubAccounts.b);
    expect((await retired(clubAccounts.a))?.accessTokenEnc).toEqual(expect.any(String));
    // La cuenta nueva genera su propio checkout.
    const fromB = await startB();
    expect(fromB.id).not.toBe(intent.id);

    walletRemote('a-1', intent.id, intent.amountCents);
    const repeated = await Promise.all(Array.from({ length: 6 }, (_, i) => notifyWallet('a-1', clubAccounts.a, i % 2 ? 'APPROVED' : 'UPDATED')));
    for (const res of repeated) expect(res.status, JSON.stringify(res.body)).toBe(200);
    await Promise.all([runJobs(), runJobs(), reconcile(services, orgB)]);
    await runJobs();
    expect(await paymentsB()).toHaveLength(1);

    await reconnect(clubAccounts.a);
    await Promise.all([notifyWallet('a-1', clubAccounts.a), notifyWallet('a-1', clubAccounts.a, 'AGAIN')]);
    await Promise.all([runJobs(), reconcile(services, orgB), reconcile(services, orgB)]);
    await runJobs();
    expect(await paymentsB()).toHaveLength(1);
    expect(await walletB()).toMatchObject({ status: 'CONNECTED', pendingNotices: 0 });
    // La copia retenida de A sobra: A volvió a ser la conectada.
    expect((await retired(clubAccounts.a))?.accessTokenEnc).toBeNull();
    const run = (await walletB()).lastReconciliation;
    expect(run.discrepancies).toEqual([]);
  });

  it('las credenciales de la cuenta reemplazada se borran cuando no le quedan cobros abiertos', async () => {
    await charge('Segunda', 3_000);
    await startB();
    await reconnect(clubAccounts.b);
    await reconcile(services, orgB);
    expect((await retired(clubAccounts.a))?.accessTokenEnc).toEqual(expect.any(String));
    await db.paymentIntent.updateMany({
      where: { organizationId: orgB, providerUserId: clubAccounts.a },
      data: { expiresAt: new Date(Date.now() - 90 * 24 * 3600_000) },
    });
    remoteWallet.clear();
    await reconcile(services, orgB);
    expect(await retired(clubAccounts.a)).toMatchObject({ accessTokenEnc: null, refreshTokenEnc: null });
  });

  it('un aviso recibido antes de confirmar la desconexión queda visible y se acredita al reconectar', async () => {
    await charge('Tercera', 4_000);
    const intent = await startB();
    const before = (await paymentsB()).length;
    walletRemote('b-2', intent.id, intent.amountCents);
    await ok(notifyWallet('b-2', clubAccounts.b));
    // Se desconecta antes de que corra la cola.
    await ok(clubB.delete('/payment-methods/test_wallet?confirm=true'));
    await runJobs();
    expect(await paymentsB()).toHaveLength(before);
    expect(await walletB()).toMatchObject({ status: 'REVOKED', pendingNotices: 1 });

    // Reconectar OTRA cuenta no consulta ni cierra los avisos de B.
    await reconnect(clubAccounts.c);
    await runJobs();
    expect(await paymentsB()).toHaveLength(before);
    expect(await walletB()).toMatchObject({ status: 'CONNECTED', pendingNotices: 1 });
    expect(await db.webhookEvent.findFirstOrThrow({ where: { organizationId: orgB, resourceId: 'b-2' } }))
      .toMatchObject({ providerUserId: clubAccounts.b, processedAt: null });

    await reconnect(clubAccounts.b);
    await runJobs();
    expect(await paymentsB()).toHaveLength(before + 1);
    expect(await walletB()).toMatchObject({ pendingNotices: 0 });
  });

  it('revocada y reconectada con otra cuenta: los avisos de la anterior siguen pendientes', async () => {
    await charge('Cuarta', 5_000);
    const intent = await startB();
    const before = (await paymentsB()).length;
    walletRemote('b-3', intent.id, intent.amountCents);
    revokedAccounts.add(clubAccounts.b);
    await ok(notifyWallet('b-3', clubAccounts.b));
    await runJobs();
    await reconnect(clubAccounts.c);
    await runJobs();
    expect(await walletB()).toMatchObject({ pendingNotices: 1, reconnectRequired: false });
    expect(await paymentsB()).toHaveLength(before);
    revokedAccounts.delete(clubAccounts.b);
    await reconnect(clubAccounts.b);
    await runJobs();
    expect(await paymentsB()).toHaveLength(before + 1);
    expect(await walletB()).toMatchObject({ pendingNotices: 0 });
  });

  it('si la cuenta reemplazada deja de aceptar sus credenciales, el aviso queda guardado y visible', async () => {
    await charge('Quinta', 6_000);
    const intent = await startB();
    await reconnect(clubAccounts.c);
    walletRemote('b-4', intent.id, intent.amountCents);
    revokedAccounts.add(clubAccounts.b);
    await ok(notifyWallet('b-4', clubAccounts.b));
    await runJobs();
    expect(await walletB()).toMatchObject({ status: 'CONNECTED', pendingNotices: 1 });
    expect((await retired(clubAccounts.b))?.accessTokenEnc).toBeNull();
    revokedAccounts.delete(clubAccounts.b);
  });
});
