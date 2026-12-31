import { randomBytes, randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import type { Services } from '../../config/services';
import { createCrypto } from '../../infrastructure/crypto/crypto';
import { withTenant } from '../../infrastructure/database/tenant';
import { drainJobs } from '../../infrastructure/jobs/queue';
import { type PaymentProvider, ProviderAuthError, ProviderError, type ProviderPayment } from '../../infrastructure/payments/provider';
import { createJobHandlers } from '../../jobs';
import { adminClient, apiAs, createTokens, createUser, deleteOrganizations, runtimeClient, testDni, type TestUser } from '../../testing/helpers';
import { getIntentPayments } from './intent-payments';
import { reconcile } from './reconcile.service';
import { startCheckout } from './checkout.service';
import { syncPayment } from './sync.service';
import { withRetiredToken } from './retired.service';
import { withAccessToken } from './access-token';
import { createPrismaClient } from '../../infrastructure/database/prismaClient';

/**
 * Cuentas reemplazadas y avisos pendientes (ADR 0003). Cada caso usa clubes nuevos y una billetera
 * de prueba cuyos pagos son por cuenta, como en un proveedor real.
 */
const db = adminClient();
const client = runtimeClient();
const crypto = createCrypto(randomBytes(32).toString('base64'))!;
const payments = new Map<string, Map<string, ProviderPayment>>();
const revoked = new Set<string>();
const broken = new Set<string>();
let nextAccount = '';

/** Puntos donde una prueba frena o cambia al proveedor. */
const hooks: {
  createCheckout?: () => Promise<void>;
  /** Después de leer el pago: frena la consulta con lo leído ya en la mano. */
  getPayment?: () => Promise<void>;
  listPayments?: () => Promise<void>;
  refresh?: (refreshToken: string) => Promise<{ accessToken: string; refreshToken: string }>;
} = {};
/** Cuentas cuyos cobros listó la conciliación. */
const listedBy: string[] = [];
/** Cuentas con las que se consultó cada pago. */
const consultedBy: [string, string][] = [];
/** Cuentas cuyo acceso está por vencer al conectarse. */
const expiring = new Set<string>();

const of = (account: string) => payments.get(account) ?? payments.set(account, new Map()).get(account)!;
const tokens = (providerUserId: string) => ({
  providerUserId, accessToken: 'ACCESS', refreshToken: expiring.has(providerUserId) ? 'R1' : null,
  expiresAt: new Date(Date.now() + (expiring.has(providerUserId) ? 30_000 : 86400_000)),
});
const wallet: PaymentProvider = {
  id: 'test_wallet', displayName: 'Billetera de prueba', referencePrefix: 'tw', webhookSlug: 'test-wallet',
  capabilities: { notifications: true, reconciliation: true },
  refreshBeforeMs: 60_000,
  authorizationUrl: (state) => `https://wallet.test/auth?state=${encodeURIComponent(state)}`,
  exchangeCode: async () => tokens(nextAccount),
  refresh: async (refreshToken) => {
    if (!hooks.refresh) throw new ProviderAuthError('revocado');
    return { providerUserId: 'renovada', expiresAt: new Date(Date.now() + 86400_000), ...(await hooks.refresh(refreshToken)) };
  },
  createCheckout: async (_token, { intentId }) => {
    await hooks.createCheckout?.();
    return { id: `w-${intentId}`, url: `https://wallet.test/pay/${intentId}` };
  },
  getPayment: async (_token, id, { accountId }) => {
    consultedBy.push([id, accountId]);
    if (broken.has(accountId)) throw new ProviderError('caída');
    if (revoked.has(accountId)) throw new ProviderAuthError('revocado');
    const found = of(accountId).get(id);
    const read = found ? { ...found } : null;
    await hooks.getPayment?.();
    return read;
  },
  listPayments: async (_token, _since, { accountId }) => {
    listedBy.push(accountId);
    await hooks.listPayments?.();
    if (broken.has(accountId)) throw new ProviderError('caída');
    return [...of(accountId).values()];
  },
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

/* eslint-disable @typescript-eslint/no-explicit-any */
async function ok<T extends { status: number; body: any }>(pending: PromiseLike<T>, status = 200): Promise<any> {
  const res = await pending;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const runJobs = () => drainJobs(client, createJobHandlers(services));
const notify = async (account: string, id: string, status = 'APPROVED') => {
  await ok(request(app).post('/api/v1/webhooks/test-wallet').send({ account, id, status }));
  await runJobs();
};
const pay = (account: string, id: string, intent: { id: string; amountCents: bigint }, status: ProviderPayment['status'] = 'APPROVED') =>
  of(account).set(id, {
    id, status, amountCents: intent.amountCents, refundedCents: 0n, currency: 'ARS', paidAt: new Date(), approvedAt: new Date(), externalReference: intent.id,
  });
const unique = (name: string) => `${name}-${randomUUID()}`;

/** Un club con una familia que debe, su link y la billetera conectada a `account`. */
async function club(account: string) {
  const owner = await createUser(keys, 'avisos');
  users.push(owner);
  const id = (await ok(apiAs(app, owner).post('/organizations', { name: 'Avisos' }), 201)).id as string;
  orgIds.push(id);
  const api = apiAs(app, owner, id);
  const { id: categoryId } = await ok(api.post('/categories', { name: 'Activo', amountCents: 100 }), 201);
  const { id: accountId } = await ok(api.post('/accounts', { people: [{ firstName: 'Ana', lastName: 'Aviso', categoryId, dni: testDni() }] }), 201);
  const charge = (amountCents: number) =>
    ok(api.post(`/accounts/${accountId}/charges`, { type: 'REGISTRATION', concept: `Cuota ${randomUUID()}`, amountCents, dueDate: '2026-08-20' }), 201);
  const connect = async (next: string) => {
    nextAccount = next;
    const { url } = await ok(api.post('/payment-methods/test_wallet/connect?confirm=true'));
    await ok(api.post('/payment-methods/callback?confirm=true', { code: 'c', state: new URL(url).searchParams.get('state') }));
    await runJobs();
  };
  await charge(10_000);
  await connect(account);
  const { messages } = await ok(api.post('/collection-messages', {}));
  const token = messages[0].link.split('/').at(-1) as string;
  return {
    id, api, accountId, charge, connect,
    /** El socio toca «pagar» en su link. */
    token,
    async checkout() {
      const { url } = await startCheckout(services, token, undefined);
      return db.paymentIntent.findFirstOrThrow({ where: { id: url.split('/').at(-1)! } });
    },
    disconnect: () => ok(api.delete('/payment-methods/test_wallet?confirm=true')),
    debt: async () => Number((await ok(api.get(`/accounts/${accountId}/statement`))).totals.debtCents),
    method: async () => (await ok(api.get('/payment-methods'))).methods[0],
    notices: async () => (await ok(api.get('/payment-methods/notices'))).accounts,
    discrepancies: async () => (await db.reconciliationRun.findFirstOrThrow({ where: { organizationId: id }, orderBy: { createdAt: 'desc' } }))
      .discrepancies as { reference: string; detail: string }[],
    payments: () => db.payment.findMany({ where: { organizationId: id }, include: { reversal: true } }),
  };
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

describe('reconciliación con más de una cuenta', () => {
  it('que falle una cuenta retenida no frena a la actual, y el error sale al final', async () => {
    const [a, b] = [unique('a'), unique('b')];
    const c = await club(a);
    await c.checkout();
    await c.connect(b);
    const intent = await c.checkout();
    pay(b, unique('p'), intent);
    broken.add(a);
    await expect(reconcile(services, c.id)).rejects.toThrow('caída');
    expect(await c.debt()).toBe(0);
  });

  it('A→B→A: solo se omite lo asentado antes del cambio; lo posterior que falte se informa', async () => {
    const [a, b] = [unique('a'), unique('b')];
    const c = await club(a);
    const first = await c.checkout();
    const old = unique('old');
    pay(a, old, first);
    await notify(a, old);
    await c.connect(b);
    await c.connect(a);
    // El anterior se asentó mucho antes de los cambios.
    await db.paymentRetiredAccount.updateMany({ where: { organizationId: c.id }, data: { retiredAt: new Date(Date.now() - 3600_000) } });
    await c.charge(2_000);
    const later = unique('later');
    pay(a, later, await c.checkout());
    await notify(a, later);
    of(a).clear();
    await reconcile(services, c.id);
    // Los dos faltan en el proveedor: el asentado después del cambio se informa igual.
    expect((await c.discrepancies()).map((d) => d.reference)).toContain(later);
  });

  it('con la cuenta retenida en un club y conectada en otro, ninguno ve pagos del otro', async () => {
    const shared = unique('s');
    const first = await club(shared);
    await first.checkout();
    await first.connect(unique('b'));
    const second = await club(shared);
    const intent = await second.checkout();
    const id = unique('second');
    pay(shared, id, intent);
    await reconcile(services, first.id);
    expect(JSON.stringify(await first.discrepancies())).not.toContain(id);
    expect(await first.payments()).toHaveLength(0);
    await reconcile(services, second.id);
    expect(await second.debt()).toBe(0);
  });
});

describe('la cuenta pasa a otro club', () => {
  it('el pago con el link viejo llega como aviso al club del cobro, con familia y monto', async () => {
    const shared = unique('s');
    const first = await club(shared);
    const intent = await first.checkout();
    await first.disconnect();
    const second = await club(shared);
    const id = unique('viejo');
    pay(shared, id, intent);
    await notify(shared, id);
    await reconcile(services, second.id);

    expect(await second.discrepancies()).toEqual([]);
    expect(await second.notices()).toEqual([]);
    const [group] = await first.notices();
    expect(group).toMatchObject({
      provider: 'test_wallet', providerAccountId: shared, count: 1,
      notices: [{ resourceId: id, paymentStatus: 'APPROVED', match: { family: { id: first.accountId }, amountCents: 10_000, paymentId: null } }],
    });
    expect(await first.debt()).toBe(10_000);
  });
});

describe('cambiar de cuenta y desconectar a la vez', () => {
  it('desconectar espera al link que se está generando', async () => {
    const c = await club(unique('a'));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const acquired = new Promise<void>((resolve) => (locked = resolve));
    const holder = db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`payment-method:${c.id}`}, 0))::text`;
      locked();
      await held;
    }, { timeout: 20_000 });
    await acquired;
    let done = false;
    const disconnecting = c.disconnect().then(() => { done = true; });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(done).toBe(false);
    release();
    await Promise.all([holder, disconnecting]);
    expect(done).toBe(true);
  });

  it('dos renovaciones a la vez de una cuenta retenida gastan un solo refresh token', async () => {
    const c = await club(unique('a'));
    const account = unique('retenida');
    await db.paymentRetiredAccount.create({
      data: {
        organizationId: c.id, provider: 'test_wallet', providerUserId: account, keepUntil: new Date(Date.now() + 3600_000),
        accessTokenEnc: crypto.encrypt('VIEJO', c.id), refreshTokenEnc: crypto.encrypt('R1', c.id), tokenExpiresAt: new Date(),
      },
    });
    let refreshes = 0;
    const provider: PaymentProvider = {
      ...wallet,
      refresh: async () => {
        refreshes += 1;
        await new Promise((resolve) => setTimeout(resolve, 200));
        return { providerUserId: account, accessToken: 'NUEVO', refreshToken: 'R2', expiresAt: new Date(Date.now() + 86400_000) };
      },
    };
    const call = async (token: string) => {
      if (token === 'VIEJO') throw new ProviderAuthError('vencido');
      return token;
    };
    const use = () => withRetiredToken({ ...services, crypto }, c.id, provider, account, call);
    // Quien no consigue el lock no espera: falla para reintentar, o ya encuentra lo renovado.
    const results = await Promise.allSettled([use(), use()]);
    for (const result of results) {
      if (result.status === 'fulfilled') expect(result.value).toBe('NUEVO');
      else expect(result.reason).toBeInstanceOf(ProviderError);
    }
    expect(await use()).toBe('NUEVO');
    expect(refreshes).toBe(1);
  });
});

describe('devolución que el proveedor no puede informar', () => {
  it('queda visible sin vencimiento, el dueño la registra una sola vez y no se duplica si llega después', async () => {
    const [a, b] = [unique('a'), unique('b')];
    const c = await club(a);
    const id = unique('p');
    pay(a, id, await c.checkout());
    await notify(a, id);
    expect(await c.debt()).toBe(0);
    // Sin cobros abiertos: la cuenta queda registrada sin credenciales.
    await db.paymentIntent.updateMany({ where: { organizationId: c.id }, data: { updatedAt: new Date(Date.now() - 2 * 3600_000) } });
    await c.connect(b);
    const retired = await db.paymentRetiredAccount.findFirstOrThrow({ where: { organizationId: c.id, providerUserId: a } });
    expect(retired.accessTokenEnc).toBeNull();
    await db.paymentRetiredAccount.updateMany({ where: { organizationId: c.id }, data: { keepUntil: new Date(0) } });

    pay(a, id, { id: (await db.paymentIntent.findFirstOrThrow({ where: { organizationId: c.id } })).id, amountCents: 10_000n }, 'REVERSED');
    await notify(a, id, 'REFUNDED');
    const [payment] = await c.payments();
    expect((await c.notices())[0]).toMatchObject({
      providerAccountId: a, notices: [{ match: { family: { id: c.accountId }, amountCents: 10_000, paymentId: payment!.id, reversed: false } }],
    });

    const url = `/accounts/${c.accountId}/payments/${payment!.id}/refund`;
    await ok(c.api.post(url, {}), 400);
    const admin = await createUser(keys, 'avisos-adm');
    users.push(admin);
    await ok(apiAs(app, admin).get('/me/organizations'));
    await ok(c.api.post('/members', { email: admin.email }), 201);
    await ok(apiAs(app, admin, c.id).post(url, { reason: 'x' }), 403);
    await ok(c.api.post(url, { reason: 'Le devolvimos en efectivo' }));
    await ok(c.api.post(url, { reason: 'Otra vez' }));
    expect(await c.debt()).toBe(10_000);
    expect(await c.notices()).toEqual([]);
    expect(await db.auditLog.count({ where: { organizationId: c.id, action: 'refund-recorded' } })).toBe(1);

    await c.connect(a);
    await notify(a, id, 'CHARGEBACK');
    await reconcile(services, c.id);
    const after = await c.payments();
    expect(after).toHaveLength(1);
    expect(after[0]!.reversal?.reason).toBe('Le devolvimos en efectivo');
    expect(await c.debt()).toBe(10_000);
  });
});

describe('cuenta cerrada: no más avisos de ventas ajenas', () => {
  const body = (account: string, stopNotices: boolean) =>
    ({ provider: 'test_wallet', providerAccountId: account, reason: 'Ya no la usamos', stopNotices });

  /** Un club que cobró con `account`, la desconectó y cerró sus avisos. */
  async function closed() {
    const account = unique('c');
    const c = await club(account);
    const paid = unique('cobrado');
    const intent = await c.checkout();
    pay(account, paid, intent);
    await notify(account, paid);
    await c.disconnect();
    await notify(account, unique('venta'));
    await ok(c.api.post('/payment-methods/notices/dismiss', body(account, true)));
    return { c, account, paid };
  }

  it('un aviso sin coincidencia se registra como ignorado y no suma pendientes', async () => {
    const { c, account } = await closed();
    const other = unique('venta');
    await notify(account, other);
    expect((await c.method()).pendingNotices).toBe(0);
    expect(await db.webhookEvent.findFirstOrThrow({ where: { organizationId: c.id, resourceId: other } }))
      .toMatchObject({ outcome: 'ignored', processedAt: expect.any(Date) });
    const log = await db.auditLog.findFirstOrThrow({ where: { organizationId: c.id, action: 'dismiss' } });
    expect(log.after).toMatchObject({ stopNotices: true });
  });

  it('uno que coincide con un pago asentado sigue apareciendo', async () => {
    const { c, account, paid } = await closed();
    await notify(account, paid, 'REFUNDED');
    expect((await c.notices())[0]).toMatchObject({ providerAccountId: account, notices: [{ resourceId: paid }] });
  });

  it('uno que coincide por la referencia de un cobro sigue apareciendo', async () => {
    const account = unique('c');
    const c = await club(account);
    const intent = await c.checkout();
    await c.disconnect();
    await notify(account, unique('venta'));
    await ok(c.api.post('/payment-methods/notices/dismiss', body(account, true)));
    const second = await club(account);
    const id = unique('tarde');
    pay(account, id, intent);
    await notify(account, id);
    expect((await c.notices())[0]).toMatchObject({ notices: [{ resourceId: id, match: { family: { id: c.accountId } } }] });
    expect(await second.notices()).toEqual([]);
  });

  it('reconectar la cuenta la reabre; sin `stopNotices` los avisos siguen llegando', async () => {
    const { c, account } = await closed();
    await c.connect(account);
    await c.disconnect();
    await notify(account, unique('venta'));
    expect((await c.method()).pendingNotices).toBe(1);
    await ok(c.api.post('/payment-methods/notices/dismiss', { ...body(account, false), stopNotices: undefined }));
    await notify(account, unique('venta'));
    expect((await c.method()).pendingNotices).toBe(1);
  });
});

describe('cerrar avisos de una cuenta que no vuelve', () => {
  it('solo el dueño, con motivo, confirmando si coinciden con un cobro, y sin borrar nada', async () => {
    const a = unique('a');
    const c = await club(a);
    const id = unique('p');
    pay(a, id, await c.checkout());
    await notify(a, id);
    await c.disconnect();
    await db.paymentRetiredAccount.upsert({
      where: { organizationId_provider_providerUserId: { organizationId: c.id, provider: 'test_wallet', providerUserId: a } },
      create: { organizationId: c.id, provider: 'test_wallet', providerUserId: a, keepUntil: new Date() },
      update: {},
    });
    await notify(a, id, 'REFUNDED');
    await notify(a, unique('otra-venta'));
    const body = { provider: 'test_wallet', providerAccountId: a, reason: 'Se cerró la cuenta' };
    const url = '/payment-methods/notices/dismiss';
    await ok(c.api.post(url, { ...body, reason: ' ' }), 400);
    expect(await ok(c.api.post(url, body), 409)).toMatchObject({ matchedNotices: 1 });
    expect((await c.method()).pendingNotices).toBe(2);
    await ok(c.api.post(url, { ...body, providerAccountId: 'otra' }), 404);
    expect(await ok(c.api.post(`${url}?confirm=true`, body))).toEqual({ dismissed: 2 });
    expect(await c.notices()).toEqual([]);
    const events = await withTenant(c.id, (tx) => tx.webhookEvent.findMany({ where: { outcome: 'dismissed' } }), client);
    expect(events).toHaveLength(2);
    const log = await db.auditLog.findFirstOrThrow({ where: { organizationId: c.id, action: 'dismiss' } });
    expect(log.after).toMatchObject({ providerAccountId: a, count: 2, reason: 'Se cerró la cuenta' });
    expect((log.after as { ids: string[] }).ids.sort()).toEqual(events.map((e) => e.id).sort());
  });
});

/** Una barrera: `wait` se queda hasta `release`; `reached` avisa cuando llegaron `n`. */
function gate(n = 1) {
  let release!: () => void;
  let arrive!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  let count = 0;
  return { release, reached, wait: async () => { if (++count === n) arrive(); await released; } };
}

/** El cliente de la base, que ejecuta `then` justo después de la transacción número `nth`. */
function afterTransaction(nth: number, then: () => Promise<unknown>): Services {
  let count = 0;
  const proxy = new Proxy(client, {
    get(target, key) {
      if (key !== '$transaction') return Reflect.get(target, key);
      return async (...args: Parameters<typeof client.$transaction>) => {
        const result = await target.$transaction(...args);
        if (++count === nth) await then();
        return result;
      };
    },
  });
  return { ...services, client: proxy };
}

const integrationOf = (organizationId: string) => db.paymentIntegration.findFirstOrThrow({ where: { organizationId } });

describe('H1: un aviso solo se cierra con la cuenta que se consultó', () => {
  for (const annotated of [true, false]) {
    it(`cambio de cuenta antes de obtener el token (${annotated ? 'aviso con cuenta' : 'aviso anterior, sin cuenta'})`, async () => {
      const [a, b] = [unique('a'), unique('b')];
      const c = await club(a);
      const id = unique('p');
      pay(a, id, await c.checkout());
      await db.webhookEvent.create({
        data: {
          organizationId: c.id, provider: 'test_wallet', eventKey: id, topic: 'order', resourceId: id,
          providerUserId: annotated ? a : null,
        },
      });
      // Con la cuenta en el aviso, el cambio ya ocurrió al buscar el token. Sin ella, ocurre justo
      // después de leer cuál es la conectada, que es la primera transacción.
      if (annotated) await c.connect(b);
      const running = annotated ? services : afterTransaction(1, () => c.connect(b));
      await syncPayment(running, c.id, id, 'test_wallet', annotated ? a : undefined);
      const asked = consultedBy.filter(([p]) => p === id).map(([, account]) => account);
      // Un aviso sin cuenta anotada también se prueba con la nueva al conectarla, sin cerrarlo.
      if (annotated) expect(asked).toEqual([a]);
      else expect(asked).toContain(a);
      expect(await c.debt()).toBe(0);
      await notify(a, id);
      await notify(a, id, 'AGAIN');
      expect(await c.payments()).toHaveLength(1);
    });
  }

  it('aviso de A que llega a la cola cuando ya cobra B y A no tiene credenciales: queda pendiente', async () => {
    const [a, b] = [unique('a'), unique('b')];
    const c = await club(a);
    const id = unique('p');
    await c.connect(b);
    await db.webhookEvent.create({
      data: { organizationId: c.id, provider: 'test_wallet', eventKey: id, topic: 'order', resourceId: id, providerUserId: a },
    });
    expect(await syncPayment(services, c.id, id, 'test_wallet', a)).toBe('not-connected');
    expect(consultedBy.filter(([p]) => p === id)).toEqual([]);
    expect((await c.method()).pendingNotices).toBe(1);
  });

  it('cambio de cuenta durante la renovación: se consulta A y lo renovado queda en la copia de A', async () => {
    const [a, b] = [unique('a'), unique('b')];
    expiring.add(a);
    const c = await club(a);
    const intent = await c.checkout();
    const id = unique('p');
    pay(a, id, intent);
    const pause = gate();
    hooks.refresh = async () => {
      await pause.wait();
      return { accessToken: 'NUEVO', refreshToken: 'R2' };
    };
    const syncing = syncPayment(services, c.id, id, 'test_wallet', a);
    await pause.reached;
    await c.connect(b);
    pause.release();
    await syncing;
    delete hooks.refresh;
    expect(consultedBy.filter(([p]) => p === id).map(([, account]) => account)).toEqual([a]);
    expect(await c.debt()).toBe(0);
    const retired = await db.paymentRetiredAccount.findFirstOrThrow({ where: { organizationId: c.id, providerUserId: a } });
    expect([crypto.decrypt(retired.accessTokenEnc!, c.id), crypto.decrypt(retired.refreshTokenEnc!, c.id)]).toEqual(['NUEVO', 'R2']);
    expect((await integrationOf(c.id)).providerUserId).toBe(b);
  });
});

describe('H2: un link no se entrega si la cuenta cambió mientras se preparaba', () => {
  it('desconectar con el proveedor respondiendo: pide confirmación y el link no sale', async () => {
    const c = await club(unique('a'));
    const pause = gate();
    hooks.createCheckout = pause.wait;
    const starting = startCheckout(services, c.token, undefined);
    const outcome = expect(starting).rejects.toMatchObject({ status: 409 });
    await pause.reached;
    expect(await ok(c.api.delete('/payment-methods/test_wallet'), 409)).toMatchObject({ openCheckouts: 1 });
    await c.disconnect();
    pause.release();
    await outcome;
    delete hooks.createCheckout;
    expect(await db.paymentIntent.findFirstOrThrow({ where: { organizationId: c.id } }))
      .toMatchObject({ checkoutUrl: null, preparingUntil: null });
  });

  it('dos inicios a la vez con la misma selección terminan en el mismo link', async () => {
    const c = await club(unique('a'));
    const pause = gate(2);
    hooks.createCheckout = pause.wait;
    const both = Promise.all([startCheckout(services, c.token, undefined), startCheckout(services, c.token, undefined)]);
    await pause.reached;
    pause.release();
    const [one, two] = await both;
    delete hooks.createCheckout;
    expect(one.url).toBe(two.url);
    expect(await db.paymentIntent.count({ where: { organizationId: c.id } })).toBe(1);
  });

  it('una preparación que se cortó deja de contar al vencer', async () => {
    const c = await club(unique('a'));
    await db.paymentIntent.create({
      data: {
        organizationId: c.id, accountId: c.accountId, chargeIds: [], amountCents: 1n, provider: 'test_wallet',
        preparingUntil: new Date(Date.now() - 1000), expiresAt: new Date(Date.now() + 3600_000),
      },
    });
    expect((await c.method()).openCheckouts).toBe(0);
  });
});

describe('renovación más lenta que una transacción común', () => {
  it('con 6 s de respuesta no se pierde lo renovado, en la cuenta actual ni en la retenida', async () => {
    const a = unique('a');
    expiring.add(a);
    const c = await club(a);
    hooks.refresh = async () => {
      await new Promise((resolve) => setTimeout(resolve, 6_000));
      return { accessToken: 'LENTO', refreshToken: 'R2' };
    };
    await reconcile(services, c.id);
    expect(crypto.decrypt((await integrationOf(c.id)).refreshTokenEnc!, c.id)).toBe('R2');
    const old = unique('retenida');
    await db.paymentRetiredAccount.create({
      data: {
        organizationId: c.id, provider: 'test_wallet', providerUserId: old, keepUntil: new Date(Date.now() + 3600_000),
        accessTokenEnc: crypto.encrypt('VIEJO', c.id), refreshTokenEnc: crypto.encrypt('R1', c.id), tokenExpiresAt: new Date(),
      },
    });
    const token = await withRetiredToken({ ...services, crypto }, c.id, wallet, old, async (value) => {
      if (value === 'VIEJO') throw new ProviderAuthError('vencido');
      return value;
    });
    delete hooks.refresh;
    expect(token).toBe('LENTO');
    const row = await db.paymentRetiredAccount.findFirstOrThrow({ where: { organizationId: c.id, providerUserId: old } });
    expect(crypto.decrypt(row.accessTokenEnc!, c.id)).toBe('LENTO');
  }, 40_000);
});

describe('cerrar avisos mientras otro proceso cierra uno', () => {
  it('la respuesta y la auditoría cuentan solo los modificados', async () => {
    const [a, b] = [unique('a'), unique('b')];
    const c = await club(a);
    await c.connect(b);
    const ids = [unique('1'), unique('2')];
    await db.webhookEvent.createMany({
      data: ids.map((id) => ({
        organizationId: c.id, provider: 'test_wallet', eventKey: id, topic: 'order', resourceId: id, providerUserId: a,
      })),
    });
    const pause = gate();
    const other = db.$transaction(async (tx) => {
      await tx.webhookEvent.updateMany({
        where: { organizationId: c.id, resourceId: ids[0] }, data: { processedAt: new Date(), outcome: 'recorded' },
      });
      await pause.wait();
    });
    await pause.reached;
    const dismissing = ok(c.api.post('/payment-methods/notices/dismiss', { provider: 'test_wallet', providerAccountId: a, reason: 'Cerrada' }));
    await new Promise((resolve) => setTimeout(resolve, 500));
    pause.release();
    await other;
    expect(await dismissing).toEqual({ dismissed: 1 });
    const log = await db.auditLog.findFirstOrThrow({ where: { organizationId: c.id, action: 'dismiss' } });
    expect(log.after).toMatchObject({ count: 1 });
  });
});

describe('devolución parcial de una cuenta que pasó a otro club', () => {
  it('conocida solo por la conciliación, avisa al club del cobro y el otro no ve nada', async () => {
    const shared = unique('s');
    const first = await club(shared);
    const id = unique('p');
    pay(shared, id, await first.checkout());
    await notify(shared, id);
    await first.connect(unique('b'));
    await db.paymentRetiredAccount.updateMany({ where: { organizationId: first.id }, data: { accessTokenEnc: null, refreshTokenEnc: null } });
    const second = await club(shared);
    of(shared).get(id)!.refundedCents = 4_000n;
    await reconcile(services, second.id);
    await reconcile(services, second.id);
    expect(await second.discrepancies()).toEqual([]);
    expect(await second.notices()).toEqual([]);
    const [group] = await first.notices();
    expect(group).toMatchObject({
      count: 1,
      notices: [{ resourceId: id, paymentStatus: 'PARTIAL_REFUND', refundedCents: 4_000, match: { family: { id: first.accountId }, amountCents: 10_000 } }],
    });
  });
});

describe('cada cobro en línea recuerda su intención', () => {
  it('con un duplicado real y una devolución, la intención devuelve los dos', async () => {
    const a = unique('a');
    const c = await club(a);
    const intent = await c.checkout();
    const ofIntent = () => withTenant(c.id, (tx) => getIntentPayments(tx, c.id, intent.id), client);
    expect(await ofIntent()).toMatchObject({ state: 'PENDING', payments: [] });
    const [one, two] = [unique('1'), unique('2')];
    pay(a, one, intent);
    await notify(a, one);
    pay(a, two, intent);
    await notify(a, two);
    pay(a, one, intent, 'REVERSED');
    await notify(a, one, 'REFUNDED');
    const result = await ofIntent();
    expect(result).toMatchObject({ accountId: c.accountId, state: 'PAID' });
    expect(result!.payments.map((p) => [p.externalReference, Boolean(p.reversal)])).toEqual([[`tw:${one}`, true], [`tw:${two}`, false]]);
  });

  it('otro club no ve la intención ni puede colgar un pago de ella', async () => {
    const first = await club(unique('a'));
    const intent = await first.checkout();
    const other = await club(unique('b'));
    expect(await withTenant(other.id, (tx) => getIntentPayments(tx, other.id, intent.id), client)).toBeNull();
    await expect(withTenant(other.id, (tx) => tx.payment.create({
      data: {
        organizationId: other.id, accountId: other.accountId, intentId: intent.id, amountCents: 1n, method: 'ONLINE',
        provider: 'test_wallet', paidAt: new Date(), externalReference: unique('tw'),
      },
    }), client)).rejects.toThrow(/Foreign key|intent_id/i);
  });
});

/** Adelanta los reintentos pendientes y los corre. */
const retry = async (organizationId: string) => {
  await db.job.updateMany({ where: { organizationId, status: 'PENDING' }, data: { runAt: new Date(0) } });
  await runJobs();
};
const eventsOf = (organizationId: string) => db.webhookEvent.findMany({ where: { organizationId } });
const reasons = async (c: Awaited<ReturnType<typeof club>>) =>
  (await c.notices() as { notices: { reason: string; resourceId: string }[] }[]).flatMap((g) => g.notices);

describe('un «no existe» no cierra el aviso', () => {
  it('si desconectan antes del reintento, el aviso queda a la vista', async () => {
    const a = unique('a');
    const c = await club(a);
    await c.checkout();
    const id = unique('p');
    await notify(a, id);
    expect(await eventsOf(c.id)).toMatchObject([{ processedAt: null, outcome: null }]);
    await c.disconnect();
    await retry(c.id);
    expect(await reasons(c)).toMatchObject([{ resourceId: id, reason: 'account-unavailable' }]);
  });

  it('agotados los reintentos queda para el dueño, y se cierra si la conciliación lo encuentra', async () => {
    const a = unique('a');
    const c = await club(a);
    const intent = await c.checkout();
    const id = unique('p');
    await notify(a, id);
    for (let i = 0; i < 3; i += 1) await retry(c.id);
    expect(await reasons(c)).toEqual([]);
    await retry(c.id);
    expect(await reasons(c)).toMatchObject([{ resourceId: id, reason: 'not-found' }]);
    expect((await c.method()).pendingNotices).toBe(1);
    pay(a, id, intent);
    await reconcile(services, c.id);
    expect(await reasons(c)).toEqual([]);
    expect(await c.debt()).toBe(0);
  });

  it('un aviso anterior, sin cuenta anotada, tampoco queda escondido', async () => {
    const c = await club(unique('a'));
    const id = unique('p');
    await db.webhookEvent.create({
      data: { organizationId: c.id, provider: 'test_wallet', eventKey: id, topic: 'order', resourceId: id },
    });
    await syncPayment(services, c.id, id, 'test_wallet');
    expect(await reasons(c)).toEqual([]);
    await syncPayment(services, c.id, id, 'test_wallet', undefined, true);
    expect(await reasons(c)).toMatchObject([{ resourceId: id, reason: 'not-found' }]);
  });
});

describe('conciliación con un cambio de cuenta en el medio', () => {
  it('lo de la cuenta nueva no se atribuye a la anterior', async () => {
    const [a, b] = [unique('a'), unique('b')];
    const c = await club(a);
    await c.checkout();
    listedBy.length = 0;
    // La segunda transacción es la que lee cuál es la cuenta conectada.
    await reconcile(afterTransaction(2, () => c.connect(b)), c.id);
    expect(listedBy).toEqual([a]);
  });
});

describe('dos inicios a la vez y uno falla', () => {
  for (const failing of [0, 1]) {
    it(`falla el ${failing === 0 ? 'primero' : 'segundo'}: el otro sigue contando como abierto`, async () => {
      const c = await club(unique('a'));
      const gates = [gate(), gate()];
      let calls = 0;
      hooks.createCheckout = async () => {
        const call = calls++;
        await gates[call]!.wait();
        if (call === failing) throw new ProviderError('caído');
      };
      const starts = [startCheckout(services, c.token, undefined)];
      const results = [starts[0]!.then(() => 'ok', () => 'error')];
      await gates[0]!.reached;
      starts.push(startCheckout(services, c.token, undefined));
      results.push(starts[1]!.then(() => 'ok', () => 'error'));
      await gates[1]!.reached;
      gates[failing]!.release();
      expect(await results[failing]).toBe('error');
      expect((await c.method()).openCheckouts).toBe(1);
      gates[1 - failing]!.release();
      expect(await results[1 - failing]).toBe('ok');
      delete hooks.createCheckout;
    });
  }
});

describe('renovación colgada', () => {
  it('no agota el pool: con el token vigente se sigue, vencido falla rápido y otro club no se entera', async () => {
    const a = unique('a');
    expiring.add(a);
    const c = await club(a);
    const other = await club(unique('b'));
    const pooled = createPrismaClient(process.env.RUNTIME_DATABASE_URL, { maxConnections: 8 });
    const online = { ...services, client: pooled, crypto, payments: wallet };
    const use = () => withAccessToken(online, c.id, wallet, async (token) => token);
    const otherClub = () => withTenant(other.id, (tx) => tx.account.count(), pooled);
    for (const expired of [false, true]) {
      await db.paymentIntegration.updateMany({
        where: { organizationId: c.id }, data: { tokenExpiresAt: new Date(Date.now() + (expired ? -1000 : 30_000)) },
      });
      const pause = gate();
      hooks.refresh = async () => {
        await pause.wait();
        return { accessToken: 'NUEVO', refreshToken: 'R2' };
      };
      const holder = use();
      await pause.reached;
      const rest = await Promise.allSettled(Array.from({ length: 9 }, use));
      expect(await otherClub()).toBe(1);
      for (const result of rest) {
        if (expired) expect(result).toMatchObject({ status: 'rejected', reason: expect.any(ProviderError) });
        else expect(result).toEqual({ status: 'fulfilled', value: 'ACCESS' });
      }
      pause.release();
      expect(await holder).toBe('NUEVO');
      // Se vuelve al token de antes para la segunda vuelta.
      await db.paymentIntegration.updateMany({
        where: { organizationId: c.id },
        data: { accessTokenEnc: crypto.encrypt('ACCESS', c.id), refreshTokenEnc: crypto.encrypt('R1', c.id) },
      });
    }
    delete hooks.refresh;
    await pooled.$disconnect();
  }, 30_000);
});

describe('el mismo link pagado dos veces', () => {
  it('se registran los dos, el repetido queda para revisar y se puede devolver', async () => {
    const a = unique('a');
    const c = await club(a);
    const intent = await c.checkout();
    const [one, two] = [unique('1'), unique('2')];
    pay(a, one, intent);
    await notify(a, one);
    expect(await reasons(c)).toEqual([]);
    pay(a, two, intent);
    await notify(a, two);
    await notify(a, two, 'AGAIN');
    expect(await c.payments()).toHaveLength(2);
    const [group] = await c.notices();
    expect(group).toMatchObject({ count: 1, notices: [{ resourceId: two, reason: 'duplicate' }] });
    const { match } = group.notices[0];
    await ok(c.api.post(`/accounts/${match.family.id}/payments/${match.paymentId}/refund`, { reason: 'Pagó dos veces' }), 200);
    expect(await reasons(c)).toEqual([]);
    expect(await c.debt()).toBe(0);
  });

  // Una app propia: el tope de pedidos por minuto es por app, y estos casos hacen muchos.
  beforeAll(() => {
    app = createApp({ auth: { runtimeClient: client, keys: keys.keys }, services });
  });

  /** Una cuota de 70.500 pagada dos veces con el mismo link. */
  async function paidTwice() {
    const a = unique('a');
    const c = await club(a);
    const intent = await c.checkout();
    const [one, two] = [unique('1'), unique('2')];
    for (const id of [one, two]) {
      pay(a, id, intent);
      await notify(a, id);
    }
    const [group] = await c.notices();
    const { match } = group.notices[0];
    expect(match).toMatchObject({ surplus: true, paidAt: expect.any(String) });
    const all = await c.payments();
    const id = (resource: string) => all.find((p) => p.externalReference!.endsWith(`:${resource}`))!.id;
    const url = (resource: string) => `/accounts/${c.accountId}/payments/${id(resource)}/refund`;
    const refunded = async (resource: string) => {
      pay(a, resource, intent, 'REVERSED');
      await notify(a, resource, 'REFUNDED');
    };
    const live = async () => (await c.payments()).filter((p) => !p.reversal).length;
    const amount = Number(intent.amountCents);
    return { a, c, one, two, url, refunded, live, amount };
  }
  const repeated = { reason: 'Pagó dos veces', repeated: true };

  it('el primero ya se devolvió en el proveedor y el aviso no se procesó: no se registra el segundo', async () => {
    const { a, c, one, two, url, live, amount } = await paidTwice();
    of(a).get(one)!.status = 'REVERSED';
    const { error } = await ok(c.api.post(url(two), repeated), 409);
    expect(error).toContain(`número ${one} ya figura devuelto`);
    expect(await live()).toBe(2);
    await notify(a, one, 'REFUNDED');
    expect(await live()).toBe(1);
    expect(await c.debt()).toBe(0);
    expect(await reasons(c)).toEqual([]);
    expect(amount).toBeGreaterThan(0);
  });

  it('con el proveedor caído no se registra, ni por el aviso ni por la ficha', async () => {
    const { a, c, two, url, live } = await paidTwice();
    broken.add(a);
    for (const body of [repeated, { reason: 'Desde la ficha' }]) {
      expect((await ok(c.api.post(url(two), body), 409)).error).toContain('No pudimos confirmarlo con Billetera de prueba');
    }
    expect(await live()).toBe(2);
    broken.delete(a);
    await ok(c.api.post(url(two), repeated));
    expect(await live()).toBe(1);
    expect(await c.debt()).toBe(0);
  });

  it('una devolución parcial no se registra como total, ni por el aviso ni por la ficha', async () => {
    const { a, c, two, url, live } = await paidTwice();
    of(a).get(two)!.refundedCents = 2_000n;
    for (const body of [repeated, { reason: 'Desde la ficha' }]) {
      expect((await ok(c.api.post(url(two), body), 409)).error).toContain('se devolvió una parte');
    }
    expect(await live()).toBe(2);
    expect(await c.debt()).toBe(0);
    // La parte quedó anotada una sola vez, por más que se intente dos veces.
    const noted = await db.paymentRefund.findMany({ where: { organizationId: c.id } });
    expect(noted.map((r) => r.amountCents)).toEqual([2_000n]);
  });

  /** La parcial entra, por su aviso, justo después de que el control leyó el pago sin ella (`nth` consulta). */
  function partialDuringCheck(account: string, resource: string, nth = 1) {
    let calls = 0;
    hooks.getPayment = async () => {
      if (++calls !== nth) return;
      delete hooks.getPayment;
      of(account).get(resource)!.refundedCents = 2_000n;
      await notify(account, resource, 'PARTIALLY_REFUNDED');
    };
  }

  it('una parcial que entra mientras se consulta: no se registra la total, ni por el aviso ni por la ficha', async () => {
    for (const body of [repeated, { reason: 'Desde la ficha' }]) {
      const { a, c, two, url, live } = await paidTwice();
      partialDuringCheck(a, two);
      expect((await ok(c.api.post(url(two), body), 409)).error).toContain('se devolvió una parte');
      expect(await live()).toBe(2);
      expect(await c.debt()).toBe(0);
      expect((await db.paymentRefund.findMany({ where: { organizationId: c.id } })).map((r) => r.amountCents)).toEqual([2_000n]);
    }
  });

  it('una parcial del otro pago que entra mientras se consulta: el repetido no se revierte', async () => {
    const { a, c, one, two, url, live } = await paidTwice();
    // La segunda consulta es la del otro pago: ya se había leído sin la parcial.
    partialDuringCheck(a, one, 2);
    expect((await ok(c.api.post(url(two), repeated), 409)).error).toContain('ya no lo cubre');
    expect(await live()).toBe(2);
    expect(await c.debt()).toBe(0);
    // Y la pantalla deja de ofrecerlo: del otro pago ya no queda lo suficiente.
    expect((await c.notices())[0].notices[0].match).toMatchObject({ surplus: false });
  });

  it('con una parcial en el otro pago, el repetido no se devuelve', async () => {
    const { a, c, one, two, url, live } = await paidTwice();
    of(a).get(one)!.refundedCents = 2_000n;
    expect((await ok(c.api.post(url(two), repeated), 409)).error).toContain(`del pago número ${one}`);
    expect(await live()).toBe(2);
  });

  it('devuelven el primero en el proveedor: el aviso se cierra y el segundo ya no se puede devolver como repetido', async () => {
    const { c, one, two, url, refunded, live } = await paidTwice();
    await refunded(one);
    expect(await reasons(c)).toEqual([]);
    await ok(c.api.post(url(two), repeated), 409);
    expect(await live()).toBe(1);
    expect(await c.debt()).toBe(0);
  });

  it('devuelven el primero a mano desde la cuenta: lo mismo', async () => {
    const { c, one, two, url, live } = await paidTwice();
    await ok(c.api.post(url(one), { reason: 'Se lo devolvimos' }));
    expect(await reasons(c)).toEqual([]);
    await ok(c.api.post(url(two), repeated), 409);
    expect(await live()).toBe(1);
    expect(await c.debt()).toBe(0);
  });

  it('devuelven el segundo: la cuota sigue paga con el primero, y el doble clic no devuelve de más', async () => {
    const { c, two, url, live } = await paidTwice();
    const [first, second] = await Promise.all([c.api.post(url(two), repeated), c.api.post(url(two), repeated)]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(await reasons(c)).toEqual([]);
    expect(await live()).toBe(1);
    expect(await c.debt()).toBe(0);
  });

  it('devuelven los dos en el proveedor: la familia vuelve a deber la cuota una sola vez', async () => {
    const { c, one, two, refunded, live, amount } = await paidTwice();
    await refunded(one);
    await refunded(two);
    expect(await reasons(c)).toEqual([]);
    expect(await live()).toBe(0);
    expect(await c.debt()).toBe(amount);
  });

  it('el aviso del proveedor por el primero y el registro del segundo a la vez: queda un pago y sin deuda', async () => {
    for (let round = 0; round < 3; round += 1) {
      const { c, one, two, url, refunded, live } = await paidTwice();
      const [, res] = await Promise.all([refunded(one), c.api.post(url(two), repeated)]);
      // Gana uno de los dos: o se registra el segundo (y el primero llega después) o se rechaza.
      expect([200, 409]).toContain(res.status);
      if (res.status === 409) {
        expect(await live()).toBe(1);
        expect(await c.debt()).toBe(0);
      } else {
        expect(await live()).toBe(0);
      }
      expect(await reasons(c)).toEqual([]);
    }
  });

  it('«cerrar estos» cierra los que se vieron, no el que llegó después', async () => {
    const { a, c } = await paidTwice();
    const [group] = await c.notices();
    const seen = group.notices.map((n: { id: string }) => n.id);
    // Más que lo que quedó a favor, para que haya algo que pagar.
    await c.charge(30_000);
    const later = await c.checkout();
    const third = unique('3');
    for (const id of [third, unique('4')]) {
      pay(a, id, later);
      await notify(a, id);
    }
    await ok(c.api.post('/payment-methods/notices/dismiss?confirm=true', {
      provider: 'test_wallet', providerAccountId: a, reason: 'Los dejamos', onlyReason: 'duplicate', noticeIds: seen,
    }));
    const left = (await c.notices())[0].notices;
    expect(left).toHaveLength(1);
    expect(seen).not.toContain(left[0].id);
    expect(left[0].resourceId).not.toBe(third);
  });

  it('pedir el control dos veces en el mismo minuto dice cómo está el primero', async () => {
    const c = await club(unique('a'));
    // Lejos del cambio de minuto, para que los tres pedidos caigan en el mismo.
    if (new Date().getSeconds() > 50) await new Promise((resolve) => setTimeout(resolve, 11_000));
    expect((await ok(c.api.post('/payment-methods/reconcile'), 202)).state).toBe('running');
    await runJobs();
    expect((await ok(c.api.post('/payment-methods/reconcile'), 202)).state).toBe('done');
    expect((await ok(c.api.get('/payment-methods/reconcile'))).state).toBe('done');
  }, 30_000);

  it('si un medio de cobro no responde, el control no figura como listo', async () => {
    const a = unique('a');
    const c = await club(a);
    broken.add(a);
    await ok(c.api.post('/payment-methods/reconcile'), 202);
    await runJobs();
    expect((await ok(c.api.get('/payment-methods/reconcile'))).state).toBe('failed');
  });

  it('los avisos y las cuentas anteriores solo llegan al dueño', async () => {
    const { a, c } = await paidTwice();
    await c.connect(unique('b'));
    expect(await c.method()).toMatchObject({ pendingNotices: 1, retainedAccounts: [{ providerAccountId: a }] });
    const admin = await createUser(keys, 'avisos-tes');
    users.push(admin);
    await ok(apiAs(app, admin).get('/me/organizations'));
    await ok(c.api.post('/members', { email: admin.email }), 201);
    const members = await ok(c.api.get('/members'));
    const { id: membershipId } = (members.members ?? members).find((m: { role: string }) => m.role === 'ADMIN');
    await ok(c.api.put(`/members/${membershipId}/permissions`, { permissions: ['finance.view'] }));
    const { methods } = await ok(apiAs(app, admin, c.id).get('/payment-methods'));
    expect(methods[0]).toMatchObject({ pendingNotices: 0, retainedAccounts: [] });
    expect(await ok(apiAs(app, admin, c.id).get('/mercado-pago'))).toMatchObject({ pendingNotices: 0 });
    expect(await ok(c.api.get('/mercado-pago'))).toMatchObject({ pendingNotices: 1 });
    await ok(apiAs(app, admin, c.id).get('/payment-methods/notices'), 403);
  });

  it('si el proveedor informa la devolución, deja de estar pendiente', async () => {
    const a = unique('a');
    const c = await club(a);
    const intent = await c.checkout();
    const [one, two] = [unique('1'), unique('2')];
    for (const id of [one, two]) {
      pay(a, id, intent);
      await notify(a, id);
    }
    pay(a, two, intent, 'REVERSED');
    await notify(a, two, 'REFUNDED');
    expect(await reasons(c)).toEqual([]);
  });
});

describe('quitar las credenciales de una cuenta anterior', () => {
  it('pide confirmar los cobros sin seguimiento, y después los avisos quedan a la vista', async () => {
    const [a, b] = [unique('a'), unique('b')];
    const c = await club(a);
    const intent = await c.checkout();
    await c.connect(b);
    expect((await c.method()).retainedAccounts).toMatchObject([{ providerAccountId: a, openCheckouts: 1 }]);
    const url = `/payment-methods/test_wallet/retained-accounts/${a}`;
    expect(await ok(c.api.delete(url), 409)).toMatchObject({ openCheckouts: 1 });
    expect((await c.method()).retainedAccounts).toHaveLength(1);
    await ok(c.api.delete(`${url}?confirm=true`));
    expect((await c.method()).retainedAccounts).toEqual([]);
    await ok(c.api.delete(url), 404);
    const id = unique('p');
    pay(a, id, intent);
    await notify(a, id);
    expect(await c.debt()).toBeGreaterThan(0);
    expect(await reasons(c)).toMatchObject([{ resourceId: id, reason: 'account-unavailable' }]);
  });
});

describe('el proveedor falla hasta el último intento', () => {
  it('el aviso queda a la vista con la cuenta conectada y la conciliación lo cierra', async () => {
    const a = unique('a');
    const c = await club(a);
    const intent = await c.checkout();
    const id = unique('p');
    pay(a, id, intent);
    broken.add(a);
    await notify(a, id);
    for (let i = 0; i < 3; i += 1) await retry(c.id);
    expect(await reasons(c)).toEqual([]);
    await retry(c.id);
    expect(await db.job.count({ where: { organizationId: c.id, type: 'payments.sync', status: 'FAILED' } })).toBe(1);
    expect(await reasons(c)).toMatchObject([{ resourceId: id, reason: 'provider-error' }]);
    broken.delete(a);
    await reconcile(services, c.id);
    expect(await reasons(c)).toEqual([]);
    expect(await c.debt()).toBe(0);
  });
});

describe('cerrar solo algunos avisos', () => {
  it('uno puntual o los de un motivo; sin filtro, todos como antes', async () => {
    const [a, b] = [unique('a'), unique('b')];
    const c = await club(a);
    await c.connect(b);
    await db.webhookEvent.createMany({
      data: [null, null, 'not-found', 'not-found'].map((outcome) => {
        const id = unique('n');
        return { organizationId: c.id, provider: 'test_wallet', eventKey: id, topic: 'order', resourceId: id, providerUserId: a, outcome };
      }),
    });
    const dismiss = (extra: object, status = 200) => ok(c.api.post('/payment-methods/notices/dismiss', {
      provider: 'test_wallet', providerAccountId: a, reason: 'Revisado', ...extra,
    }), status);
    const [first] = (await reasons(c) as unknown as { id: string; reason: string }[]).filter((n) => n.reason === 'account-unavailable');
    await dismiss({ noticeId: first!.id, stopNotices: true }, 400);
    expect(await dismiss({ noticeId: first!.id })).toEqual({ dismissed: 1 });
    expect(await dismiss({ onlyReason: 'not-found' })).toEqual({ dismissed: 2 });
    expect(await reasons(c)).toMatchObject([{ reason: 'account-unavailable' }]);
    expect(await dismiss({})).toEqual({ dismissed: 1 });
  });
});

describe('una línea por pago', () => {
  it('repetir la entrega no hace nada y una nueva reabre la misma línea', async () => {
    const a = unique('a');
    const c = await club(a);
    const id = unique('p');
    pay(a, id, await c.checkout());
    await notify(a, id);
    await notify(a, id);
    expect(await eventsOf(c.id)).toMatchObject([{ outcome: 'recorded' }]);
    of(a).get(id)!.status = 'REVERSED';
    await notify(a, id, 'REFUNDED');
    expect(await eventsOf(c.id)).toMatchObject([{ outcome: 'reversed' }]);
    expect(await c.debt()).toBeGreaterThan(0);
  });
});

/** El aviso entra y queda encolado, sin correr los trabajos. */
const deliver = (account: string, id: string, status = 'APPROVED') =>
  ok(request(app).post('/api/v1/webhooks/test-wallet').send({ account, id, status }));

describe('un aviso que llega mientras se consulta el anterior', () => {
  /** Deja el trabajo del «aprobado» en curso, entra la devolución y sigue con `before`. */
  async function refundDuringSync(before: (c: Awaited<ReturnType<typeof club>>, account: string) => Promise<void>) {
    const a = unique('a');
    const c = await club(a);
    const id = unique('p');
    pay(a, id, await c.checkout());
    const pause = gate();
    let first = true;
    hooks.getPayment = async () => {
      if (!first) return;
      first = false;
      await pause.wait();
    };
    await deliver(a, id);
    const running = runJobs();
    await pause.reached;
    of(a).get(id)!.status = 'REVERSED';
    await deliver(a, id, 'REFUNDED');
    await before(c, a);
    pause.release();
    await running;
    delete hooks.getPayment;
    return { c, a, id };
  }

  it('la devolución que falla los cinco intentos queda a la vista', async () => {
    const { c, a, id } = await refundDuringSync(async (_c, account) => { broken.add(account); });
    for (let i = 0; i < 4; i += 1) await retry(c.id);
    broken.delete(a);
    expect(await reasons(c)).toMatchObject([{ resourceId: id, reason: 'provider-error' }]);
  });

  it('si desconectan antes de consultarla, queda a la vista', async () => {
    const { c, id } = await refundDuringSync((club) => club.disconnect());
    expect(await reasons(c)).toMatchObject([{ resourceId: id, reason: 'account-unavailable' }]);
  });

  it('dos entregas casi simultáneas: una línea, dos versiones, y se cierra al consultarlas', async () => {
    const a = unique('a');
    const c = await club(a);
    const id = unique('p');
    pay(a, id, await c.checkout());
    await Promise.all([deliver(a, id), deliver(a, id, 'UPDATED')]);
    expect(await eventsOf(c.id)).toMatchObject([{ processedAt: null, version: 2 }]);
    await runJobs();
    expect(await eventsOf(c.id)).toMatchObject([{ outcome: expect.stringMatching(/recorded|unchanged/) }]);
    expect(await c.payments()).toHaveLength(1);
  });

  it('la conciliación tampoco cierra lo que llegó mientras preguntaba', async () => {
    const a = unique('a');
    const c = await club(a);
    const id = unique('p');
    pay(a, id, await c.checkout());
    await db.webhookEvent.create({
      data: {
        organizationId: c.id, provider: 'test_wallet', eventKey: `${a}:${id}`, topic: 'order', resourceId: id,
        providerUserId: a, outcome: 'not-found',
      },
    });
    hooks.listPayments = async () => { await deliver(a, id, 'UPDATED'); };
    await reconcile(services, c.id);
    delete hooks.listPayments;
    expect(await eventsOf(c.id)).toMatchObject([{ processedAt: null, version: 1 }]);
  });
});

