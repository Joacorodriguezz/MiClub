import { randomBytes, randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { readAuthEnv } from '../../config/auth';
import { adminClient, deleteOrganizations, runtimeClient, TEST_AUTH_SECRET } from '../../testing/helpers';
import { createIdentity, type Identity } from './identity';

/**
 * La identidad propia contra Postgres real: ingreso, token de 5 minutos, sesión viva,
 * recuperación de contraseña, registro cerrado y límites de intentos.
 */
const db = adminClient();
const runtime = runtimeClient();
const NEW_PASSWORD = `t-${randomBytes(12).toString('hex')}`;
const PASSWORD = `t-${randomBytes(12).toString('hex')}`;

const GENEROUS = {
  signInPerIp: { window: 60, max: 1000 },
  signInPerAccount: { window: 600, max: 1000 },
  resetPerAccount: { window: 3600, max: 1000 },
  resetPerIp: { window: 60, max: 1000 },
};

let identity: Identity;
let app: Express;

const appFor = (id: Identity) =>
  createApp({
    identityHandler: id.handler,
    auth: { runtimeClient: runtime, keys: id.keys, sessionAlive: (sid) => id.sessionAlive(sid), identity: id, frontendUrl: 'http://localhost:5173' },
  });
const orgIds: string[] = [];
const emails: string[] = [];

const newEmail = (name: string) => {
  const email = `${name}-${randomUUID().slice(0, 8)}@test.local`;
  emails.push(email);
  return email;
};

beforeAll(async () => {
  process.env.AUTH_BASE_URL = 'http://127.0.0.1:3100';
  process.env.AUTH_DATABASE_URL ??= 'postgresql://miclub_auth@localhost:55460/miclub_test';
  process.env.BETTER_AUTH_SECRET = TEST_AUTH_SECRET;
  const env = readAuthEnv()!;
  identity = createIdentity({
    env,
    limits: GENEROUS,
  });
  app = appFor(identity);
});

afterAll(async () => {
  await deleteOrganizations(db, orgIds);
  // El rol de identidad no borra cuentas (nada se borra): la limpieza del test usa el rol dueño.
  for (const table of ['session', 'account']) {
    await db.$executeRawUnsafe(`DELETE FROM auth."${table}" WHERE "userId" IN (SELECT id FROM auth."user" WHERE email = ANY($1))`, emails);
  }
  await db.$executeRawUnsafe('DELETE FROM auth."user" WHERE email = ANY($1)', emails);
  await identity.close();
  await db.$disconnect();
  await runtime.$disconnect();
});

async function signIn(email: string, password = PASSWORD, ip?: string) {
  const req = request(app).post('/api/auth/sign-in/email').set('Origin', 'http://localhost:5173');
  if (ip) req.set('X-Forwarded-For', ip);
  return req.send({ email, password });
}

/** Ingresa y devuelve el token de sesión y un JWT de 5 minutos. */
async function login(email: string) {
  const res = await signIn(email);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const session = res.headers['set-auth-token'] as string;
  expect(session).toBeTruthy();
  const jwt = await request(app).get('/api/auth/token').set('Authorization', `Bearer ${session}`);
  expect(jwt.status).toBe(200);
  return { session, jwt: jwt.body.token as string };
}

async function newUser(name: string) {
  const email = newEmail(name);
  const { id } = await identity.createUser({ email, password: PASSWORD, name });
  return { email, id };
}

describe('registro y claves', () => {
  it('el registro abierto está cerrado', async () => {
    const res = await request(app)
      .post('/api/auth/sign-up/email')
      .set('Origin', 'http://localhost:5173')
      .send({ email: newEmail('abierto'), password: PASSWORD, name: 'x' });
    expect(res.status).toBeGreaterThanOrEqual(400);
    const created = await identity.findUserIdByEmail(emails.at(-1)!);
    expect(created).toBeNull();
  });

  it('las rutas de administración de la librería no se exponen', async () => {
    const res = await request(app).post('/api/auth/admin/create-user').send({ email: 'x@test.local', password: PASSWORD, name: 'x' });
    expect(res.status).toBe(404);
  });

  it('el JWT es ES256 con emisor y audiencia propios y dura 5 minutos', async () => {
    const user = await newUser('jwt');
    const { jwt } = await login(user.email);
    const [header, payload] = jwt.split('.').slice(0, 2).map((part) => JSON.parse(Buffer.from(part!, 'base64url').toString()));
    expect(header.alg).toBe('ES256');
    expect(payload.iss).toBe('http://127.0.0.1:3100/api/auth');
    expect(payload.aud).toBe('miclub-api');
    expect(payload.sub).toBe(user.id);
    expect(payload.exp - payload.iat).toBeLessThanOrEqual(300);
    expect(payload.sid).toBeTruthy();
  });
});

describe('qué token acepta la API', () => {
  it('acepta el JWT real, y rechaza vencido, de otra clave y alg none', async () => {
    const user = await newUser('tokens');
    const { jwt } = await login(user.email);
    const call = (token: string) => request(app).get('/api/v1/me/organizations').set('Authorization', `Bearer ${token}`);
    expect((await call(jwt)).status).toBe(200);

    const claims = JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString());
    const other = await generateKeyPair('ES256');
    const forged = await new SignJWT({ email: user.email, sid: claims.sid })
      .setProtectedHeader({ alg: 'ES256', kid: JSON.parse(Buffer.from(jwt.split('.')[0]!, 'base64url').toString()).kid })
      .setSubject(user.id).setIssuer(claims.iss).setAudience(claims.aud).setIssuedAt().setExpirationTime('5m')
      .sign(other.privateKey);
    expect((await call(forged)).status).toBe(401);

    const expired = await new SignJWT({ email: user.email, sid: claims.sid })
      .setProtectedHeader({ alg: 'ES256', kid: 'x' }).setSubject(user.id).setIssuer(claims.iss).setAudience(claims.aud)
      .setIssuedAt(Math.floor(Date.now() / 1000) - 600).setExpirationTime(Math.floor(Date.now() / 1000) - 300)
      .sign(other.privateKey);
    expect((await call(expired)).status).toBe(401);

    const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const none = `${part({ alg: 'none' })}.${part({ sub: user.id, iss: claims.iss, aud: claims.aud, sid: claims.sid, exp: claims.exp })}.`;
    expect((await call(none)).status).toBe(401);
    expect((await call('basura')).status).toBe(401);
    await exportJWK(other.publicKey);
  });

  it('cerrar sesión corta el JWT al instante, sin esperar los 5 minutos', async () => {
    const user = await newUser('salir');
    const { session, jwt } = await login(user.email);
    const call = () => request(app).get('/api/v1/me/organizations').set('Authorization', `Bearer ${jwt}`);
    expect((await call()).status).toBe(200);
    const out = await request(app).post('/api/auth/sign-out').set('Origin', 'http://localhost:5173').set('Authorization', `Bearer ${session}`).send({});
    expect(out.status).toBe(200);
    expect((await call()).status).toBe(401);
  });
});

describe('recuperar contraseña', () => {
  const outbox = async (to: string) =>
    (await identity.pool.query<{ link: string }>('SELECT link FROM auth.email_outbox WHERE to_email = $1 AND kind = $2 ORDER BY created_at DESC LIMIT 1', [to, 'password-reset'])).rows[0]?.link;

  it('responde igual exista o no el mail, y solo guarda el mail de quien existe', async () => {
    const user = await newUser('olvido');
    const ask = (email: string) =>
      request(app).post('/api/auth/request-password-reset').set('Origin', 'http://localhost:5173').send({ email, redirectTo: 'http://localhost:5173/restablecer' });
    const known = await ask(user.email);
    const unknown = await ask(newEmail('fantasma'));
    expect(unknown.status).toBe(known.status);
    expect(unknown.body).toEqual(known.body);
    await new Promise((r) => setTimeout(r, 300));
    expect(await outbox(user.email)).toContain('/restablecer#');
    expect(await outbox(emails.at(-1)!)).toBeUndefined();
  });

  it('cambiar la contraseña corta todas las sesiones y el link sirve una sola vez', async () => {
    const user = await newUser('cambio');
    const { jwt } = await login(user.email);
    const call = () => request(app).get('/api/v1/me/organizations').set('Authorization', `Bearer ${jwt}`);
    expect((await call()).status).toBe(200);

    await request(app).post('/api/auth/request-password-reset').set('Origin', 'http://localhost:5173').send({ email: user.email, redirectTo: 'http://localhost:5173/restablecer' });
    await new Promise((r) => setTimeout(r, 300));
    const token = (await outbox(user.email))!.split('#')[1]!;

    const weak = await request(app).post('/api/auth/reset-password').set('Origin', 'http://localhost:5173').send({ token, newPassword: 'corta' });
    expect(weak.status).toBe(400);
    const done = await request(app).post('/api/auth/reset-password').set('Origin', 'http://localhost:5173').send({ token, newPassword: NEW_PASSWORD });
    expect(done.status).toBe(200);

    expect((await call()).status).toBe(401);
    expect((await signIn(user.email)).status).toBe(401);
    expect((await signIn(user.email, NEW_PASSWORD)).status).toBe(200);
    const again = await request(app).post('/api/auth/reset-password').set('Origin', 'http://localhost:5173').send({ token, newPassword: `t-${randomBytes(12).toString('hex')}` });
    expect(again.status).toBeGreaterThanOrEqual(400);
  });
});

describe('cambio de contraseña desde la sesión', () => {
  const change = (session: string, currentPassword: string, newPassword: string) =>
    request(app).post('/api/auth/change-password').set('Origin', 'http://localhost:5173').set('Authorization', `Bearer ${session}`)
      .send({ currentPassword, newPassword });

  it('aplica la misma política que el reseteo y corta las otras sesiones', async () => {
    const user = await newUser('cambio-sesion');
    const here = await login(user.email);
    const other = await login(user.email);
    const otherCall = () => request(app).get('/api/v1/me/organizations').set('Authorization', `Bearer ${other.jwt}`);
    expect((await otherCall()).status).toBe(200);

    expect((await change(here.session, PASSWORD, 'password123')).status).toBe(400);
    expect((await change(here.session, PASSWORD, 'corta')).status).toBe(400);
    expect((await otherCall()).status).toBe(200);

    const next = `t-${randomBytes(12).toString('hex')}`;
    expect((await change(here.session, PASSWORD, next)).status).toBe(200);
    // Quien robó o dejó abierta otra sesión no sigue adentro después del cambio.
    expect((await otherCall()).status).toBe(401);
    expect((await signIn(user.email, next)).status).toBe(200);
  });
});

describe('límite de intentos', () => {
  let tight: Identity;
  let tightApp: Express;
  const attempt = (email: string, ip: string) =>
    request(tightApp).post('/api/auth/sign-in/email').set('Origin', 'http://localhost:5173').set('X-Forwarded-For', ip).send({ email, password: `t-${randomBytes(12).toString('hex')}` });

  beforeAll(async () => {
    await identity.pool.query('DELETE FROM auth."rateLimit"');
    await identity.pool.query('DELETE FROM auth.attempt_counter');
    tight = createIdentity({
      env: readAuthEnv()!,
      limits: { ...GENEROUS, signInPerIp: { window: 60, max: 4 }, signInPerAccount: { window: 600, max: 3 } },
    });
    tightApp = appFor(tight);
  });
  afterAll(async () => {
    await identity.pool.query('DELETE FROM auth."rateLimit"');
    await identity.pool.query('DELETE FROM auth.attempt_counter');
    await tight.close();
  });

  it('una IP falsificada en X-Forwarded-For no evade el tope por IP', async () => {
    // Sin TRUST_PROXY el X-Forwarded-For del cliente se ignora: todos cuentan como la misma IP.
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      statuses.push((await attempt(`nadie-${i}-${randomUUID().slice(0, 6)}@test.local`, `203.0.113.${i + 1}`)).status);
    }
    expect(statuses.slice(0, 3)).not.toContain(429);
    expect(statuses.slice(4)).toEqual([429, 429, 429]);
  });

  it('el tope por cuenta corta aunque cambie la IP, y una cuenta inexistente responde igual', async () => {
    await identity.pool.query('DELETE FROM auth."rateLimit"');
    const user = await newUser('tope');
    const run = async (email: string) => {
      const out: number[] = [];
      for (let i = 0; i < 5; i++) {
        await identity.pool.query('DELETE FROM auth."rateLimit"'); // el tope por IP no es lo que se prueba acá
        out.push((await attempt(email, `198.51.100.${i + 1}`)).status);
      }
      return out;
    };
    const real = await run(user.email);
    const ghost = await run(newEmail('inexistente'));
    expect(real).toEqual([401, 401, 401, 429, 429]);
    expect(ghost).toEqual(real);
  });
});
