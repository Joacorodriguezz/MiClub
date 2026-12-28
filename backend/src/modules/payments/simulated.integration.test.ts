import { randomBytes } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { createServices, type Services } from '../../config/services';
import { drainJobs } from '../../infrastructure/jobs/queue';
import { createJobHandlers } from '../../jobs';
import { adminClient, apiAs, createTokens, createUser, deleteOrganizations, runtimeClient, testDni, type TestUser } from '../../testing/helpers';
import { withTenant } from '../../infrastructure/database/tenant';
import { paymentLinks } from './checkout.service';
import { getIntentResult } from './intent-result';
import { reconcile } from './reconcile.service';

/** El cobro de la demo: la página simulada recorre el mismo camino que un proveedor real. */
const db = adminClient();
const client = runtimeClient();
const env = { NODE_ENV: 'staging', MAIL_TRANSPORT: 'outbox', PAYMENTS_PROVIDER: 'fake', APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'), FRONTEND_URL: 'https://miclub.test' };

let app: Express;
let services: Services;
let owner: TestUser;
let org: string;
let club: ReturnType<typeof apiAs>;
let accountId: string;
let token: string;
const runJobs = () => drainJobs(client, createJobHandlers(services));

/* eslint-disable @typescript-eslint/no-explicit-any */
async function ok<T extends { status: number; body: any }>(pending: PromiseLike<T>, status = 200): Promise<any> {
  const res = await pending;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const start = async () => {
  const { url } = await ok(request(app).post(`/api/v1/public/pay/${token}/checkout`).send({}));
  const params = new URL(url).searchParams;
  return { key: params.get('clave')!, intentId: params.get('ref')!, amount: Number(params.get('monto')), url };
};
const view = (key: string) => request(app).get(`/api/v1/public/simulated-checkouts/${key}`);
const resolve = (key: string, result: string) => request(app).post(`/api/v1/public/simulated-checkouts/${key}`).send({ result });
const payments = () => db.payment.findMany({ where: { organizationId: org } });
const debt = async () => (await ok(club.get(`/accounts/${accountId}/statement`))).totals.debtCents;

beforeAll(async () => {
  const tokens = await createTokens();
  owner = await createUser(tokens, 'demo-cobro');
  services = createServices(client, env);
  app = createApp({ auth: { runtimeClient: client, keys: tokens.keys }, services });
  org = (await ok(apiAs(app, owner).post('/organizations', { name: 'Club Demo' }), 201)).id;
  club = apiAs(app, owner, org);
  const { url } = await ok(club.post('/mercado-pago/connect'));
  await ok(club.post('/mercado-pago/callback', { code: 'c', state: new URL(url).searchParams.get('conectar')! }));
  const { id: categoryId } = await ok(club.post('/categories', { name: 'Activo', amountCents: 100 }), 201);
  accountId = (await ok(club.post('/accounts', { people: [{ firstName: 'Ana', lastName: 'Demo', categoryId, dni: testDni() }] }), 201)).id;
  await ok(club.post(`/accounts/${accountId}/charges`, { type: 'REGISTRATION', concept: 'Matrícula', amountCents: 100_000, dueDate: '2026-08-20' }), 201);
  const { messages } = await ok(club.post('/collection-messages', { accountIds: [accountId] }));
  token = messages[0].link.split('/').at(-1);
});

afterAll(async () => {
  if (org) await deleteOrganizations(db, [org]);
  await db.user.deleteMany({ where: { authUserId: owner.authUserId } });
  await Promise.all([db.$disconnect(), client.$disconnect()]);
});

describe('pago simulado', () => {
  it('cobra el monto del servidor y solo la clave de ese cobro permite resolverlo', async () => {
    const checkout = await start();
    expect(checkout.amount).toBe(100_000);
    expect(await ok(view(checkout.key))).toMatchObject({ providerName: 'Pago simulado', amountCents: 100_000, status: null });
    // La referencia del cobro (que también está en la vuelta) no alcanza.
    await ok(resolve(checkout.intentId, 'approve'), 404);
    await ok(resolve(`${checkout.key.slice(0, -3)}AAA`, 'approve'), 404);
    await ok(resolve(token, 'approve'), 404);
    // El monto no lo elige quien paga.
    await ok(resolve(checkout.key, 'otra-cosa'), 400);
    // Nadie de afuera puede fabricar el aviso.
    await ok(request(app).post('/api/v1/webhooks/simulated').send({ account: 'x', payment: 'y', status: 'APPROVED' }), 401);
    await ok(request(app).post('/api/v1/webhooks/mercado-pago').send({}), 401);
    expect(await payments()).toHaveLength(0);
  });

  it('rechazado no acredita y se puede volver a intentar; pendiente tampoco acredita', async () => {
    const { key } = await start();
    expect(await ok(resolve(key, 'reject'))).toEqual({ status: 'REJECTED' });
    await runJobs();
    expect(await payments()).toHaveLength(0);
    expect(await ok(resolve(key, 'pending'))).toEqual({ status: 'PENDING' });
    await runJobs();
    expect(await payments()).toHaveLength(0);
    expect(await debt()).toBe(100_000);
  });

  it('aprobar acredita una sola vez, con recibo identificado como «Pago simulado»', async () => {
    const { key, intentId } = await start();
    await Promise.all([resolve(key, 'approve'), resolve(key, 'approve')]);
    await ok(resolve(key, 'approve'));
    await ok(resolve(key, 'reject'), 409);
    await runJobs();
    await reconcile(services, org);
    await reconcile(services, org);
    const recorded = await payments();
    expect(recorded).toMatchObject([{ method: 'ONLINE', provider: 'simulated', amountCents: 100_000n }]);
    expect(recorded[0]!.externalReference).toMatch(/^sim:/);
    expect(await debt()).toBe(0);
    expect((await ok(request(app).get(`/api/v1/public/pay/${token}`).query({ pago: intentId }))).paymentStatus).toBe('PAID');
    expect(await ok(club.get(`/payments/${recorded[0]!.id}/receipt`)))
      .toMatchObject({ method: 'ONLINE', provider: 'simulated', providerName: 'Pago simulado', amountCents: 100_000 });
    const statement = await ok(club.get(`/accounts/${accountId}/statement`));
    expect(statement.payments[0]).toMatchObject({ providerName: 'Pago simulado' });
    expect((await ok(club.get('/mercado-pago'))).lastReconciliation.discrepancies).toEqual([]);
  });

  it('un cobro vencido no se puede resolver, ni siquiera el que estaba pendiente', async () => {
    await ok(club.post(`/accounts/${accountId}/charges`, { type: 'REGISTRATION', concept: 'Tercera', amountCents: 7_000, dueDate: '2026-08-20' }), 201);
    const { key, intentId } = await start();
    await ok(resolve(key, 'pending'));
    await db.paymentIntent.update({ where: { id: intentId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await ok(view(key))).expired).toBe(true);
    for (const result of ['approve', 'pending', 'reject']) await ok(resolve(key, result), 409);
    await runJobs();
    expect(await debt()).toBe(7_000);
  });

  describe('el recibo de cada intento', () => {
    const charge = async (concept: string) =>
      (await ok(club.post(`/accounts/${accountId}/charges`, { type: 'REGISTRATION', concept, amountCents: 3_000, dueDate: '2026-08-20' }), 201)).id as string;
    const pay = async (intent: { key: string }) => {
      await ok(resolve(intent.key, 'approve'));
      await runJobs();
    };
    const result = (intent: { intentId: string }) => withTenant(org, (tx) => getIntentResult(tx, org, accountId, intent.intentId), client);
    const paymentOf = async (intent: { intentId: string }) => {
      const { id } = await db.simulatedPayment.findFirstOrThrow({ where: { organizationId: org, intentId: intent.intentId } });
      return (await db.payment.findFirstOrThrow({ where: { organizationId: org, externalReference: `sim:${id}` } })).id;
    };
    const refund = async (intent: { intentId: string }) =>
      ok(club.post(`/accounts/${accountId}/payments/${await paymentOf(intent)}/refund`, { reason: 'Devolución de prueba' }));
    const reversed = { status: 'REVERSED', receipt: { reversal: { reason: 'Devolución de prueba' } } };

    it('devuelto y pagado de nuevo: cada intento muestra su propio recibo', async () => {
      await charge('Cuota devuelta');
      const first = await start();
      await pay(first);
      expect(await result(first)).toMatchObject({ status: 'PAID', receipt: { id: await paymentOf(first), reversal: null } });
      await refund(first);
      expect(await result(first)).toMatchObject(reversed);
      const second = await start();
      expect(second.intentId).not.toBe(first.intentId);
      await pay(second);
      expect(await result(first)).toMatchObject({ ...reversed, receipt: { ...reversed.receipt, id: await paymentOf(first) } });
      expect(await result(second)).toMatchObject({ status: 'PAID', receipt: { id: await paymentOf(second), reversal: null } });
    });

    it('dos pagos de la misma cuota: cada uno con el suyo, y el abierto sigue pendiente', async () => {
      await charge('Cuota pagada dos veces');
      const first = await start();
      // Con otra cuota de por medio el segundo intento es distinto, y los dos incluyen la primera.
      await charge('Otra cuota');
      const second = await start();
      expect(first.intentId).not.toBe(second.intentId);
      await pay(first);
      expect(await result(second)).toEqual({ status: 'PENDING', receipt: null });
      await pay(second);
      expect(await result(first)).toMatchObject({ status: 'PAID', receipt: { id: await paymentOf(first) } });
      expect(await result(second)).toMatchObject({ status: 'PAID', receipt: { id: await paymentOf(second) } });
    });

    it('un pago anterior a guardar el vínculo: se informa que se pagó, sin recibo', async () => {
      const intent = await db.paymentIntent.create({ data: { organizationId: org, accountId, amountCents: 100n, provider: 'simulated', status: 'PAID', expiresAt: new Date() } });
      expect(await result({ intentId: intent.id })).toEqual({ status: 'PAID', receipt: null });
    });

    it('el intento de otra cuenta no se informa, tampoco con el link de pago', async () => {
      const intent = await db.paymentIntent.findFirstOrThrow({ where: { organizationId: org, accountId, payments: { some: {} } } });
      const other = await db.account.create({ data: { organizationId: org, name: 'Otra familia' } });
      expect(await withTenant(org, (tx) => getIntentResult(tx, org, other.id, intent.id), client)).toBeNull();
      const links = await withTenant(org, (tx) => paymentLinks(tx, services, org, [other.id]), client);
      const otherToken = links.get(other.id)!.split('/').at(-1)!;
      expect(await ok(request(app).get(`/api/v1/public/pay/${otherToken}`).query({ pago: intent.id })))
        .toMatchObject({ paymentStatus: null, receipt: null });
    });
  });

  it('con NODE_ENV=production la página no existe, ni con una clave válida', async () => {
    await ok(club.post(`/accounts/${accountId}/charges`, { type: 'REGISTRATION', concept: 'Otra', amountCents: 5_000, dueDate: '2026-08-20' }), 201);
    const { key } = await start();
    const before = (await payments()).length;
    const production = createServices(client, { ...env, NODE_ENV: 'production' });
    expect(production.payments).toBeNull();
    const closed = createApp({ services: production });
    await ok(request(closed).post(`/api/v1/public/simulated-checkouts/${key}`).send({ result: 'approve' }), 404);
    await ok(request(closed).get(`/api/v1/public/simulated-checkouts/${key}`), 404);
    expect(await payments()).toHaveLength(before);
  });
});
