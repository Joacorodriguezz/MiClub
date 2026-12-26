import type { PrismaClient } from '@prisma/client';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey, type KeyLike } from 'jose';
import request from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../app';

/**
 * `GET /api/v1/me/organizations` sin base de datos: qué responde cuando no hay sesión (401)
 * y cuando el servicio de identidad o la base no están disponibles (503).
 */
const ISSUER = 'http://127.0.0.1:3100/api/auth';
const PATH = '/api/v1/me/organizations';
const AUTH_USER_ID = '22222222-2222-4222-8222-222222222222';
const SESSION_ID = '33333333-3333-4333-8333-333333333333';
const UNAVAILABLE = { error: 'El servicio no está disponible. Probá de nuevo en un minuto' };

let privateKey: KeyLike;
let keys: JWTVerifyGetKey;

beforeAll(async () => {
  const pair = await generateKeyPair('ES256');
  privateKey = pair.privateKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'test-key', alg: 'ES256' }] });
});
beforeEach(() => { process.env.AUTH_BASE_URL = 'http://127.0.0.1:3100'; });
afterEach(() => { delete process.env.AUTH_BASE_URL; });

const token = (options: { exp?: string | number; audience?: string; email?: string | null } = {}) =>
  new SignJWT({ sub: AUTH_USER_ID, ...(options.email === null ? {} : { email: options.email ?? 'ana@club.test' }), sid: SESSION_ID })
    .setProtectedHeader({ alg: 'ES256', kid: 'test-key' })
    .setIssuer(ISSUER)
    .setAudience(options.audience ?? 'miclub-api')
    .setIssuedAt()
    .setExpirationTime(options.exp ?? '5m')
    .sign(privateKey);

/** Una base que no responde: todo pedido a ella falla. */
const brokenDatabase = () => new Proxy({} as PrismaClient, { get: () => () => Promise.reject(new Error('sin conexión')) });
/** Una base que NO se debe tocar. */
const untouchedDatabase = () => new Proxy({} as PrismaClient, { get() { throw new Error('se tocó la base'); } });

describe('GET /me/organizations', () => {
  it('responde 401 sin token, con basura, vencido, de otra audiencia o con la sesión cerrada, sin tocar la base', async () => {
    const app = createApp({ auth: { runtimeClient: untouchedDatabase(), keys, sessionAlive: async (sid) => sid === SESSION_ID } });
    const expected = { error: 'No autorizado' };

    const missing = await request(app).get(PATH);
    expect(missing.status).toBe(401);
    expect(missing.body).toEqual(expected);

    for (const header of ['Bearer basura', 'Basic abc', 'Bearer', `Bearer ${await token({ exp: Math.floor(Date.now() / 1000) - 60 })}`, `Bearer ${await token({ audience: 'otra-api' })}`]) {
      const res = await request(app).get(PATH).set('Authorization', header);
      expect(res.status, header.slice(0, 20)).toBe(401);
      expect(res.body).toEqual(expected);
    }

    const closed = createApp({ auth: { runtimeClient: untouchedDatabase(), keys, sessionAlive: async () => false } });
    const res = await request(closed).get(PATH).set('Authorization', `Bearer ${await token()}`);
    expect(res.status).toBe(401);
  });

  it('responde 403 si el token no trae email', async () => {
    const app = createApp({ auth: { runtimeClient: untouchedDatabase(), keys } });
    const res = await request(app).get(PATH).set('Authorization', `Bearer ${await token({ email: null })}`);
    expect(res.status).toBe(403);
  });

  it('responde 503 si la API no tiene identidad configurada', async () => {
    const res = await request(createApp()).get(PATH);
    expect(res.status).toBe(503);
    expect(res.body).toEqual(UNAVAILABLE);

    delete process.env.AUTH_BASE_URL;
    const noIssuer = await request(createApp({ auth: { runtimeClient: untouchedDatabase(), keys } })).get(PATH).set('Authorization', `Bearer ${await token()}`);
    expect(noIssuer.status).toBe(503);
    expect(noIssuer.body).toEqual(UNAVAILABLE);
  });

  it('responde 503 (no 401 ni 500) si no se puede comprobar la sesión o la base no responde', async () => {
    const authorization = `Bearer ${await token()}`;
    const sessionDown = createApp({
      auth: { runtimeClient: untouchedDatabase(), keys, sessionAlive: () => Promise.reject(new Error('base caída')) },
    });
    const a = await request(sessionDown).get(PATH).set('Authorization', authorization);
    expect(a.status).toBe(503);
    expect(a.body).toEqual(UNAVAILABLE);

    const databaseDown = createApp({ auth: { runtimeClient: brokenDatabase(), keys, sessionAlive: async () => true } });
    const b = await request(databaseDown).get(PATH).set('Authorization', authorization);
    expect(b.status).toBe(503);
    expect(b.body).toEqual(UNAVAILABLE);
  });
});
