import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from '../../app';
import { readAuthEnv } from '../../config/auth';
import { runtimeClient, TEST_AUTH_SECRET, randomSecret } from '../../testing/helpers';
import { createIdentity, DEFAULT_LIMITS } from './identity';

const runtime = runtimeClient();
let identity: ReturnType<typeof createIdentity>; let app: ReturnType<typeof createApp>;
beforeAll(() => {
  process.env.TRUST_PROXY = '1'; process.env.AUTH_BASE_URL = 'http://127.0.0.1:3100';
  process.env.AUTH_DATABASE_URL ??= 'postgresql://miclub_auth@localhost:55460/miclub_test'; process.env.BETTER_AUTH_SECRET = TEST_AUTH_SECRET;
  identity = createIdentity({ env: readAuthEnv()!, limits: { ...DEFAULT_LIMITS, requestsPerIp: { window: 60, max: 1e6 }, signInPerAccount: { window: 600, max: 0, spacingMs: 300, maxWaitMs: 300 }, signInMaxPending: 10 } });
  app = createApp({ identityHandler: identity.handler, auth: { runtimeClient: runtime, keys: identity.keys, sessionAlive: (s) => identity.sessionAlive(s), identity, frontendUrl: 'http://localhost:5173' } });
});
afterAll(async () => { await identity.close(); await runtime.$disconnect(); });
/** El tope de pedidos esperando turno por réplica (`signInMaxPending`) vale también en una ráfaga: se reserva antes de ir a la base. */
it('una ráfaga de cuentas distintas no pasa del tope de pedidos esperando', async () => {
  const base = Math.floor(Math.random() * 200) + 1;
  const t = Date.now();
  const rs = await Promise.all(Array.from({ length: 150 }, (_, i) =>
    request(app).post('/api/auth/sign-in/email').set('Origin', 'http://localhost:5173').set('X-Forwarded-For', `10.${base}.1.${i + 1}`)
      .send({ email: `ghost-${randomUUID()}@x.test`, password: randomSecret() }).then((r) => ({ s: r.status, ms: Date.now() - t }))));
  const waited = rs.filter((r) => r.s !== 429).length;
  expect(waited).toBeGreaterThan(0);
  expect(waited).toBeLessThanOrEqual(10);
}, 60000);
