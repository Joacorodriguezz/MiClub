import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app';
import { readAuthEnv } from '../../config/auth';
import { adminClient, GENEROUS_LIMITS, randomSecret, runtimeClient, TEST_AUTH_SECRET } from '../../testing/helpers';
import { createIdentity, type Identity } from './identity';

/** El pool de identidad agotado (ráfaga de ingresos): 503 con Retry-After, nunca 500 ni una sesión cerrada. */
const db = adminClient();
const runtime = runtimeClient();
const PASSWORD = randomSecret();
const ORIGIN = 'http://localhost:5173';
const email = `rafaga-${randomUUID().slice(0, 8)}@test.local`;
let identity: Identity;
let app: Express;
let cookie: string;
const extra: string[] = [email];

beforeAll(async () => {
  process.env.AUTH_BASE_URL = 'http://127.0.0.1:3100';
  process.env.AUTH_DATABASE_URL ??= 'postgresql://miclub_auth@localhost:55460/miclub_test';
  process.env.BETTER_AUTH_SECRET = TEST_AUTH_SECRET;
  // Una sola conexión y poca paciencia: la ráfaga la agota seguro.
  process.env.DB_POOL_AUTH_MAX = '1';
  process.env.DB_CONNECTION_TIMEOUT_MS = '150';
  identity = createIdentity({
    env: readAuthEnv()!,
    limits: { ...GENEROUS_LIMITS, signInPerAccount: { window: 60, max: 100000, spacingMs: 1, maxWaitMs: 1 } },
  });
  delete process.env.DB_POOL_AUTH_MAX;
  delete process.env.DB_CONNECTION_TIMEOUT_MS;
  app = createApp({
    identityHandler: identity.handler,
    auth: { runtimeClient: runtime, keys: identity.keys, sessionAlive: (sid) => identity.sessionAlive(sid), identity, frontendUrl: ORIGIN },
  });
  await identity.createUser({ email, password: PASSWORD, name: 'Ráfaga' });
  const res = await signIn();
  cookie = (res.headers['set-cookie'] as unknown as string[]).map((c) => c.split(';')[0]!).find((c) => c.startsWith('better-auth.session_token='))!;
});

afterAll(async () => {
  for (const table of ['session', 'account']) {
    await db.$executeRawUnsafe(`DELETE FROM auth.${table} WHERE "userId" IN (SELECT id FROM auth."user" WHERE email = ANY($1))`, extra);
  }
  await db.$executeRaw`DELETE FROM auth."user" WHERE email = ANY(${extra})`;
  await identity.close();
  await db.$disconnect();
  await runtime.$disconnect();
});

const post = (path: string, body: object) => request(app).post(`/api/auth${path}`).set('Origin', ORIGIN).send(body);
const get = (path: string) => request(app).get(`/api/auth${path}`).set('Origin', ORIGIN).set('Cookie', cookie);
const signIn = () => post('/sign-in/email', { email, password: PASSWORD });

describe('pool de identidad agotado', () => {
  it('responde 503 con Retry-After y un mensaje claro en ingreso, sesión, renovación y recuperación', async () => {
    const held = await identity.pool.connect();
    try {
      const responses = await Promise.all([
        signIn(), get('/get-session'), get('/token'), get('/jwks'), post('/request-password-reset', { email }),
        post('/two-factor/enable', { password: PASSWORD }).set('Cookie', cookie), post('/sign-out', {}).set('Cookie', cookie),
      ]);
      for (const res of responses) {
        expect(res.status).toBe(503);
        expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
        expect(res.body.message).toMatch(/Probá de nuevo/);
        expect(res.headers['set-cookie']).toBeUndefined();
      }
    } finally {
      held.release();
    }
    expect((await get('/token')).status).toBe(200);
  }, 30_000);

  it('una ráfaga de 80 ingresos responde 200 o 503, nunca 500', async () => {
    const statuses = (await Promise.all(Array.from({ length: 80 }, () => signIn()))).map((r) => r.status);
    expect(statuses.filter((s) => s !== 200 && s !== 503)).toEqual([]);
    expect((await signIn()).status).toBe(200);
  }, 60_000);

  it('un ingreso que terminó en 503 no queda contado como falla', async () => {
    const strict = createIdentity({
      env: readAuthEnv()!,
      limits: { ...GENEROUS_LIMITS, signInPerAccountAndIp: { window: 600, max: 2 } },
    });
    const other = createApp({ identityHandler: strict.handler });
    const own = `intento-${randomUUID().slice(0, 8)}@test.local`;
    extra.push(own);
    await strict.createUser({ email: own, password: PASSWORD, name: 'Intento' });
    const send = () => request(other).post('/api/auth/sign-in/email').set('Origin', ORIGIN).send({ email: own, password: PASSWORD });
    // La conexión se corta recién al mirar los dispositivos de confianza: el intento ya quedó contado.
    const query = strict.pool.query.bind(strict.pool) as (...args: unknown[]) => Promise<unknown>;
    const fail = vi.spyOn(strict.pool, 'query').mockImplementation((async (...args: unknown[]) => {
      if (!String(args[0]).includes('auth.trusted_login')) return query(...args);
      const held = await Promise.all(Array.from({ length: strict.pool.options.max }, () => strict.pool.connect()));
      try {
        return await query(...args);
      } finally {
        held.forEach((client) => client.release());
      }
    }) as never);
    try {
      for (let i = 0; i < 3; i++) expect((await send()).status).toBe(503);
      fail.mockRestore();
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect((await send()).status).toBe(200);
    } finally {
      fail.mockRestore();
      await strict.close();
    }
  }, 60_000);

  it('quien hace cola por su turno no ocupa ninguna conexión mientras espera', async () => {
    const queued = createIdentity({
      env: readAuthEnv()!,
      limits: { ...GENEROUS_LIMITS, signInPerAccount: { window: 60, max: 0, spacingMs: 1500, maxWaitMs: 5000 } },
    });
    const other = createApp({ identityHandler: queued.handler });
    const send = () => request(other).post('/api/auth/sign-in/email').set('Origin', ORIGIN)
      .send({ email: `nadie-${randomUUID()}@test.local`, password: PASSWORD });
    try {
      const account = `cola-${randomUUID()}@test.local`;
      const same = () => request(other).post('/api/auth/sign-in/email').set('Origin', ORIGIN).send({ email: account, password: PASSWORD });
      const first = same().then((r) => r.status);
      const second = same().then((r) => r.status);
      await new Promise((resolve) => setTimeout(resolve, 700));
      expect({ busy: queued.pool.totalCount - queued.pool.idleCount, waiting: queued.pool.waitingCount }).toEqual({ busy: 0, waiting: 0 });
      expect(await Promise.all([first, second])).toEqual([401, 401]);
      expect((await send()).status).toBe(401);
    } finally {
      await queued.close();
    }
  }, 30_000);
});
