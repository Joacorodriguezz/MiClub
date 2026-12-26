import { randomBytes, randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { readAuthEnv } from '../../config/auth';
import { adminClient, deleteOrganizations, GENEROUS_LIMITS, cookieHeader, runtimeClient, TEST_AUTH_SECRET } from '../../testing/helpers';
import { createIdentity, type Identity } from './identity';

/**
 * La identidad propia contra Postgres real: ingreso, token de 5 minutos, sesión viva,
 * recuperación de contraseña, registro cerrado y límites de intentos.
 */
const db = adminClient();
const runtime = runtimeClient();
const NEW_PASSWORD = `t-${randomBytes(12).toString('hex')}`;
const PASSWORD = `t-${randomBytes(12).toString('hex')}`;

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
    limits: GENEROUS_LIMITS,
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
  // La sesión es una cookie: ya no hay token de sesión en ningún header ni en el body.
  const session = cookieHeader(res);
  expect(session).toContain('session_token=');
  const jwt = await request(app).get('/api/auth/token').set('Cookie', session);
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

describe('la sesión es una cookie HttpOnly', () => {
  const sessionCookie = (res: request.Response) =>
    ((res.headers['set-cookie'] ?? []) as unknown as string[]).find((cookie) => cookie.includes('session_token='))!;

  it('solo viaja en una cookie HttpOnly + SameSite=Lax: ni en un header ni en el body', async () => {
    const user = await newUser('cookie');
    const res = await signIn(user.email);
    expect(res.status).toBe(200);
    const cookie = sessionCookie(res);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).not.toMatch(/;\s*Secure/i);
    expect(res.headers['set-auth-token']).toBeUndefined();
    const value = cookie.split(';')[0]!.split('=').slice(1).join('=');
    expect(JSON.stringify(res.body)).not.toContain(decodeURIComponent(value).split('.')[0]!);
    expect(res.body.token ?? null).toBeNull();
  });

  it('con una identidad "de producción" la cookie lleva Secure', async () => {
    const secure = createIdentity({ env: readAuthEnv()!, limits: GENEROUS_LIMITS, secureCookies: true });
    try {
      const user = await newUser('segura');
      const res = await request(appFor(secure)).post('/api/auth/sign-in/email').set('Origin', 'http://localhost:5173')
        .send({ email: user.email, password: PASSWORD });
      expect(res.status).toBe(200);
      expect(sessionCookie(res)).toMatch(/;\s*Secure/i);
      expect(sessionCookie(res)).toMatch(/HttpOnly/i);
    } finally {
      await secure.close();
    }
  });

  it('el token de sesión no sirve como Bearer: solo la cookie abre la sesión', async () => {
    const user = await newUser('sin-bearer');
    const { session } = await login(user.email);
    const value = decodeURIComponent(session.split('=').slice(1).join('='));
    const asBearer = await request(app).get('/api/auth/token').set('Authorization', `Bearer ${value}`);
    expect(asBearer.status).toBe(401);
    expect((await request(app).get('/api/auth/token').set('Cookie', session)).status).toBe(200);
  });
});

describe('CSRF: el origen se valida en todo lo que cambia estado', () => {
  const EVIL = 'https://malo.example';

  it('cerrar sesión con la cookie pero desde otro origen se rechaza y la sesión sigue viva', async () => {
    const user = await newUser('csrf-salir');
    const { session } = await login(user.email);
    const out = await request(app).post('/api/auth/sign-out').set('Origin', EVIL).set('Cookie', session).send({});
    expect(out.status).toBe(403);
    expect((await request(app).get('/api/auth/token').set('Cookie', session)).status).toBe(200);
  });

  it('ingresar y cambiar la contraseña desde otro origen también se rechaza', async () => {
    const user = await newUser('csrf-entrar');
    const attempt = await request(app).post('/api/auth/sign-in/email').set('Origin', EVIL).send({ email: user.email, password: PASSWORD });
    expect(attempt.status).toBe(403);
    expect(attempt.headers['set-cookie']).toBeUndefined();
    const { session } = await login(user.email);
    const change = await request(app).post('/api/auth/change-password').set('Origin', EVIL).set('Cookie', session)
      .send({ currentPassword: PASSWORD, newPassword: `t-${randomBytes(12).toString('hex')}` });
    expect(change.status).toBe(403);
    expect((await signIn(user.email)).status).toBe(200);
  });

  it('en la API de negocio, un POST con credenciales válidas desde otro origen se rechaza', async () => {
    const user = await newUser('csrf-api');
    const { jwt } = await login(user.email);
    const create = (origin?: string, extra: Record<string, string> = {}) => {
      const req = request(app).post('/api/v1/organizations').set('Authorization', `Bearer ${jwt}`).set(extra);
      if (origin) req.set('Origin', origin);
      return req.send({ name: 'Club de prueba CSRF' });
    };
    expect((await create(EVIL)).status).toBe(403);
    expect((await create('null')).status).toBe(403);
    expect((await create(undefined, { 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
    const ok = await create('http://localhost:5173', { 'Sec-Fetch-Site': 'same-origin' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    orgIds.push(ok.body.id);
    // Lo que no cambia estado no depende del origen.
    expect((await request(app).get('/api/v1/me/organizations').set('Origin', EVIL).set('Authorization', `Bearer ${jwt}`)).status).toBe(200);
  });
});

describe('mails: el outbox solo existe con MAIL_TRANSPORT=outbox explícito', () => {
  const outboxCount = async (to: string) =>
    Number((await identity.pool.query('SELECT count(*) FROM auth.email_outbox WHERE to_email = $1', [to])).rows[0].count);

  it('la configuración sin MAIL_TRANSPORT no activa el outbox', () => {
    expect(readAuthEnv({ ...process.env, MAIL_TRANSPORT: undefined })!.mailTransport).toBeNull();
    expect(readAuthEnv({ ...process.env, MAIL_TRANSPORT: 'outbox' })!.mailTransport).toBe('outbox');
  });

  it('sin transporte no se guarda ningún link de recuperación, y la respuesta no cambia', async () => {
    const bare = createIdentity({ env: { ...readAuthEnv()!, mailTransport: null }, limits: GENEROUS_LIMITS });
    try {
      expect(bare.mailer.available).toBe(false);
      const bareApp = appFor(bare);
      const user = await newUser('sin-mail');
      const ask = (email: string) => request(bareApp).post('/api/auth/request-password-reset').set('Origin', 'http://localhost:5173')
        .send({ email, redirectTo: 'http://localhost:5173/restablecer' });
      const known = await ask(user.email);
      const unknown = await ask(newEmail('nadie'));
      expect(known.status).toBe(200);
      expect(known.body).toEqual(unknown.body);
      await new Promise((r) => setTimeout(r, 300));
      expect(await outboxCount(user.email)).toBe(0);
    } finally {
      await bare.close();
    }
  });

  it('sin transporte las invitaciones responden 503 y no crean nada; con el outbox explícito, 201', async () => {
    const bare = createIdentity({ env: { ...readAuthEnv()!, mailTransport: null }, limits: GENEROUS_LIMITS });
    try {
      const bareApp = appFor(bare);
      const owner = await newUser('duena-sin-mail');
      const { jwt } = await login(owner.email);
      const org = await request(bareApp).post('/api/v1/organizations').set('Authorization', `Bearer ${jwt}`).send({ name: 'Club sin mail' });
      expect(org.status).toBe(201);
      orgIds.push(org.body.id);
      const invite = (target: Express) => request(target).post('/api/v1/members/invitations')
        .set('Authorization', `Bearer ${jwt}`).set('X-Organization-Id', org.body.id).send({ email: newEmail('invitada') });
      const refused = await invite(bareApp);
      expect(refused.status).toBe(503);
      const pending = await request(bareApp).get('/api/v1/members/invitations')
        .set('Authorization', `Bearer ${jwt}`).set('X-Organization-Id', org.body.id);
      expect(pending.body.invitations).toEqual([]);

      const accepted = await invite(app);
      expect(accepted.status, JSON.stringify(accepted.body)).toBe(201);
    } finally {
      await bare.close();
    }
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
    const out = await request(app).post('/api/auth/sign-out').set('Origin', 'http://localhost:5173').set('Cookie', session).send({});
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
    request(app).post('/api/auth/change-password').set('Origin', 'http://localhost:5173').set('Cookie', session)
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
