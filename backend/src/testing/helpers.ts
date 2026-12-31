import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { Express } from 'express';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import request from 'supertest';
import { createPrismaClient } from '../infrastructure/database/prismaClient';
import { createRuntimeClient } from '../infrastructure/database/runtimeClient';

/** Utilidades de los tests de integración. No entran en el build. */

/**
 * Secreto de Better Auth de los tests: derivado (no es un literal) y el mismo en todos los
 * archivos de test, porque comparten base y las claves JWKS se guardan cifradas con él.
 */
export const TEST_AUTH_SECRET = createHash('sha256').update('miclub-integration-tests').digest('hex');

const AUTH_BASE_URL = 'http://127.0.0.1:3100';
/** Contrato del token de la identidad propia (ver `modules/auth/identityConstants`). */
const ISSUER = `${AUTH_BASE_URL}/api/auth`;
const AUDIENCE = 'miclub-api';

function url(name: 'DATABASE_URL' | 'RUNTIME_DATABASE_URL'): string {
  const value = process.env[name];
  if (!value) throw new Error(`Falta ${name}`);
  return value;
}

/** Rol de migraciones: solo siembra y limpia. */
export const adminClient = () => createPrismaClient(url('DATABASE_URL'));
/** Rol de la API, sin BYPASSRLS. */
export const runtimeClient = () => createRuntimeClient(url('RUNTIME_DATABASE_URL'));

/**
 * Borra todo lo de esos clubes. El ledger no se puede borrar ni como dueño: hay que
 * desactivar los triggers en la transacción de limpieza.
 */
export async function deleteOrganizations(db: PrismaClient, ids: string[]): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
    const tables = await tx.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'organization_id'`;
    for (const { table_name } of tables) {
      await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE organization_id = ANY($1::uuid[])`, ids);
    }
    await tx.organization.deleteMany({ where: { id: { in: ids } } });
  });
}

/** Firma tokens como los de la identidad propia (ES256, emisor y audiencia de MiClub), con una clave local. */
export async function createTokens() {
  process.env.AUTH_BASE_URL = AUTH_BASE_URL;
  const pair = await generateKeyPair('ES256');
  const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'test', alg: 'ES256' }] });
  return {
    keys,
    sign: (sub: string, email?: string) =>
      new SignJWT({ sub, ...(email ? { email } : {}) })
        .setProtectedHeader({ alg: 'ES256', kid: 'test' })
        .setIssuer(ISSUER)
        .setAudience(AUDIENCE)
        .setExpirationTime('1h')
        .sign(pair.privateKey),
  };
}

export interface TestUser {
  authUserId: string;
  email: string;
  token: string;
}

export async function createUser(tokens: Awaited<ReturnType<typeof createTokens>>, name: string): Promise<TestUser> {
  const authUserId = randomUUID();
  const email = `${name}-${authUserId.slice(0, 8)}@test.local`;
  return { authUserId, email, token: await tokens.sign(authUserId, email) };
}

/** Cliente HTTP de una persona en un club. */
export function apiAs(app: Express, user: TestUser, organizationId?: string) {
  const send = (method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string) => {
    const req = request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${user.token}`);
    return organizationId ? req.set('X-Organization-Id', organizationId) : req;
  };
  return {
    get: (path: string) => send('get', path),
    post: (path: string, body?: object) => send('post', path).send(body ?? {}),
    patch: (path: string, body: object) => send('patch', path).send(body),
    put: (path: string, body: object) => send('put', path).send(body),
    delete: (path: string) => send('delete', path),
    raw: (path: string) => send('post', path),
  };
}

/** Límites de intentos que no estorban: los tests que no prueban los límites ingresan muchas veces. */
export const GENEROUS_LIMITS = {
  requestsPerIp: { window: 60, max: 100000 },
  requestsPerSession: { window: 60, max: 100000 },
  signInPerAccountAndIp: { window: 60, max: 100000 },
  signInPerIp: { window: 60, max: 100000 },
  signInPerAccount: { window: 60, max: 100000, spacingMs: 1, maxWaitMs: 1 },
  resetPerAccountAndIp: { window: 60, max: 100000 },
  resetPerAccount: { window: 60, max: 100000 },
  resetPerIp: { window: 60, max: 100000 },
};

/** `nombre=valor` de las cookies de una respuesta, listo para mandar en el header `Cookie`. */
export function cookieHeader(res: { headers: Record<string, unknown> }): string {
  const set = res.headers['set-cookie'];
  const list = Array.isArray(set) ? (set as string[]) : set ? [String(set)] : [];
  return list.map((cookie) => cookie.split(';')[0]).join('; ');
}

/** Un secreto al azar para los tests (contraseñas): se genera en cada corrida, nunca va escrito en el repo. */
export function randomSecret(bytes = 18): string {
  return randomBytes(bytes).toString('base64url');
}

/** Un DNI distinto en cada llamada: es obligatorio y único por club. */
export const testDni = () => String(10_000_000 + randomBytes(4).readUInt32BE() % 80_000_000);
