import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { readAuthEnv, readAuthSecrets } from '../../config/auth';
import { adminClient, cookieHeader, GENEROUS_LIMITS, runtimeClient } from '../../testing/helpers';
import { createIdentity, type Identity } from './identity';

/**
 * Rotación de `BETTER_AUTH_SECRET` (README del módulo, "Rotar el secreto"), probada contra Postgres real:
 * las claves de firma guardadas (JWKS, cifradas con el secreto) siguen sirviendo durante y después de la rotación.
 *
 * Esta prueba vacía `auth.jwks` (es un paso de la receta), por eso el config de integración corre de a un archivo.
 */
const db = adminClient();
const runtime = runtimeClient();
const PASSWORD = `t-${randomBytes(12).toString('hex')}`;
const ORIGIN = 'http://localhost:5173';
const OLD = randomBytes(32).toString('hex');
const NEW = randomBytes(32).toString('hex');

const emails: string[] = [];
const opened: Identity[] = [];

/** Una "réplica" de la API arrancada con ese entorno. */
function boot(extra: Record<string, string | undefined>) {
  process.env.AUTH_BASE_URL = 'http://127.0.0.1:3100';
  process.env.AUTH_DATABASE_URL ??= 'postgresql://miclub_auth@localhost:55460/miclub_test';
  const env = readAuthEnv({ ...process.env, BETTER_AUTH_SECRET: OLD, BETTER_AUTH_SECRETS: undefined, ...extra })!;
  const identity = createIdentity({ env, limits: GENEROUS_LIMITS });
  opened.push(identity);
  const app = createApp({
    identityHandler: identity.handler,
    auth: { runtimeClient: runtime, keys: identity.keys, sessionAlive: (sid) => identity.sessionAlive(sid), identity, frontendUrl: ORIGIN },
  });
  return { identity, app };
}

const storedKeys = async () =>
  (await db.$queryRawUnsafe<{ privateKey: string }[]>('SELECT "privateKey" FROM auth.jwks ORDER BY "createdAt"')).map((r) => r.privateKey);

async function signInAndGetJwt(app: ReturnType<typeof boot>['app'], email: string) {
  const res = await request(app).post('/api/auth/sign-in/email').set('Origin', ORIGIN).send({ email, password: PASSWORD });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const session = cookieHeader(res);
  const token = await request(app).get('/api/auth/token').set('Cookie', session);
  return { session, token };
}

const authenticatedWith = async (app: ReturnType<typeof boot>['app'], jwt: string) =>
  (await request(app).get('/api/v1/me/organizations').set('Authorization', `Bearer ${jwt}`)).status;

let email: string;

beforeAll(async () => {
  await db.$executeRawUnsafe('DELETE FROM auth.jwks');
  email = `rotacion-${randomUUID().slice(0, 8)}@test.local`;
  emails.push(email);
  await boot({}).identity.createUser({ email, password: PASSWORD, name: 'Rotación' });
});

afterAll(async () => {
  for (const table of ['session', 'account']) {
    await db.$executeRawUnsafe(`DELETE FROM auth."${table}" WHERE "userId" IN (SELECT id FROM auth."user" WHERE email = ANY($1))`, emails);
  }
  await db.$executeRawUnsafe('DELETE FROM auth."user" WHERE email = ANY($1)', emails);
  await db.$executeRawUnsafe('DELETE FROM auth.jwks');
  for (const identity of opened) await identity.close();
  await db.$disconnect();
  await runtime.$disconnect();
});

describe('rotación de BETTER_AUTH_SECRET', () => {
  it('lee BETTER_AUTH_SECRETS y rechaza lo mal formado', () => {
    expect(readAuthSecrets({ BETTER_AUTH_SECRETS: ' 2:nuevo , 1:viejo ' })).toEqual([{ version: 2, value: 'nuevo' }, { version: 1, value: 'viejo' }]);
    expect(readAuthSecrets({})).toBeUndefined();
    for (const bad of ['solo-secreto', '2:', 'x:abc', '1:a,1:b', '-1:a']) {
      expect(() => readAuthSecrets({ BETTER_AUTH_SECRETS: bad }), bad).toThrow(/BETTER_AUTH_SECRETS/);
    }
  });

  it('con el secreto viejo solo: la clave de firma queda guardada cifrada con él', async () => {
    const { app } = boot({});
    const { token } = await signInAndGetJwt(app, email);
    expect(token.status).toBe(200);
    expect(await authenticatedWith(app, token.body.token)).toBe(200);
    const keys = await storedKeys();
    expect(keys).toHaveLength(1);
    expect(keys[0]).not.toMatch(/^\$ba\$/);
  });

  it('paso 1 (desplegar con SECRETS="2:NUEVO,1:VIEJO" y SECRET=VIEJO): la clave guardada sigue sirviendo', async () => {
    const rotated = { BETTER_AUTH_SECRET: OLD, BETTER_AUTH_SECRETS: `2:${NEW},1:${OLD}` };
    const { app } = boot(rotated);
    const { token } = await signInAndGetJwt(app, email);
    expect(token.status, JSON.stringify(token.body)).toBe(200);
    expect(await authenticatedWith(app, token.body.token)).toBe(200);
    // Una réplica que todavía corre con el secreto viejo solo también acepta lo emitido por la nueva.
    const stale = boot({});
    expect(await authenticatedWith(stale.app, token.body.token)).toBe(200);
    expect(await storedKeys()).toHaveLength(1);
  });

  it('las sesiones abiertas con el secreto viejo se cierran al rotar: hay que volver a ingresar (se documenta)', async () => {
    const before = boot({});
    const { session } = await signInAndGetJwt(before.app, email);
    expect((await request(before.app).get('/api/auth/token').set('Cookie', session)).status).toBe(200);
    const after = boot({ BETTER_AUTH_SECRET: OLD, BETTER_AUTH_SECRETS: `2:${NEW},1:${OLD}` });
    const res = await request(after.app).get('/api/auth/token').set('Cookie', session);
    expect(res.status).toBe(401);
  });

  it('quitar el secreto viejo ANTES de reemplazar la clave guardada rompe la firma (por eso el orden importa)', async () => {
    const { app } = boot({ BETTER_AUTH_SECRET: NEW, BETTER_AUTH_SECRETS: `2:${NEW}` });
    const { token } = await signInAndGetJwt(app, email);
    expect(token.status).not.toBe(200);
  });

  it('paso 2 (vaciar auth.jwks): la clave nueva queda cifrada con la versión 2 y todo sigue andando', async () => {
    await db.$executeRawUnsafe('DELETE FROM auth.jwks');
    const { app } = boot({ BETTER_AUTH_SECRET: OLD, BETTER_AUTH_SECRETS: `2:${NEW},1:${OLD}` });
    const { token } = await signInAndGetJwt(app, email);
    expect(token.status, JSON.stringify(token.body)).toBe(200);
    expect(await authenticatedWith(app, token.body.token)).toBe(200);
    const keys = await storedKeys();
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^"?\$ba\$2\$/);
  });

  it('paso 3 (quitar el viejo): con solo la versión 2 se firma y se verifica, y con el secreto viejo ya no se descifra', async () => {
    const { app } = boot({ BETTER_AUTH_SECRET: NEW, BETTER_AUTH_SECRETS: `2:${NEW}` });
    const { token } = await signInAndGetJwt(app, email);
    expect(token.status, JSON.stringify(token.body)).toBe(200);
    expect(await authenticatedWith(app, token.body.token)).toBe(200);

    const old = boot({});
    const attempt = await signInAndGetJwt(old.app, email);
    expect(attempt.token.status).not.toBe(200);
  });
});
