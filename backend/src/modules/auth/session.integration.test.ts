import { randomUUID } from 'node:crypto';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey, type KeyLike } from 'jose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { createPrismaClient } from '../../infrastructure/database/prismaClient';

/**
 * Auth contra Postgres real, con el mismo par de conexiones que CI:
 * - `DATABASE_URL`: rol de migraciones. Solo siembra.
 * - `RUNTIME_DATABASE_URL`: rol de la API, sin SUPERUSER ni BYPASSRLS.
 * Si el cliente de la API es el de migraciones, el test del rol falla y
 * `GET /session` responde 503 sin leer datos del club.
 */
const SUPABASE_URL = 'http://127.0.0.1:54321';
const ISSUER = `${SUPABASE_URL}/auth/v1`;

function requiredUrl(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Falta ${name} para el test de auth`);
  }
  return value;
}

const admin = createPrismaClient(requiredUrl('DATABASE_URL'));
const runtime = createPrismaClient(requiredUrl('RUNTIME_DATABASE_URL'));

const suffix = randomUUID().slice(0, 8);
let orgA: string;
let orgB: string;
let authA: string;
let authC: string;
let userA: string;
let userB: string;
let userC: string;

let privateKey: KeyLike;
let keys: JWTVerifyGetKey;

async function sign(authUserId: string, email = `persona-${suffix}@test.local`): Promise<string> {
  return new SignJWT({ sub: authUserId, role: 'authenticated', email })
    .setProtectedHeader({ alg: 'ES256', kid: 'test-key' })
    .setIssuer(ISSUER)
    .setAudience('authenticated')
    .setExpirationTime('1h')
    .sign(privateKey);
}

beforeAll(async () => {
  process.env.SUPABASE_URL = SUPABASE_URL;
  const pair = await generateKeyPair('ES256');
  privateKey = pair.privateKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'test-key', alg: 'ES256' }] });

  const [a, b] = await Promise.all([
    admin.organization.create({ data: { name: 'Club A', slug: `club-a-${suffix}` } }),
    admin.organization.create({ data: { name: 'Club B', slug: `club-b-${suffix}` } }),
  ]);
  orgA = a.id;
  orgB = b.id;

  authA = randomUUID();
  authC = randomUUID();
  const [ua, ub, uc] = await Promise.all([
    admin.user.create({ data: { authUserId: authA, email: `a-${suffix}@test.local` } }),
    admin.user.create({ data: { authUserId: randomUUID(), email: `b-${suffix}@test.local` } }),
    admin.user.create({ data: { authUserId: authC, email: `c-${suffix}@test.local` } }),
  ]);
  userA = ua.id;
  userB = ub.id;
  userC = uc.id;

  await Promise.all([
    admin.organizationMembership.create({ data: { organizationId: orgA, userId: userA, role: 'OWNER' } }),
    admin.organizationMembership.create({ data: { organizationId: orgB, userId: userB, role: 'OWNER' } }),
    admin.organizationMembership.create({ data: { organizationId: orgA, userId: userC, role: 'ADMIN' } }),
  ]);
  await admin.organizationMembership.updateMany({
    where: { userId: userC },
    data: { deletedAt: new Date() },
  });
});

afterAll(async () => {
  await admin.organizationMembership.deleteMany({ where: { organizationId: { in: [orgA, orgB] } } });
  await admin.user.deleteMany({ where: { id: { in: [userA, userB, userC] } } });
  await admin.organization.deleteMany({ where: { id: { in: [orgA, orgB] } } });
  const { prisma } = await import('../../infrastructure/database/prisma');
  await Promise.all([admin.$disconnect(), runtime.$disconnect(), prisma.$disconnect()]);
});

// La app se arma antes de que beforeAll genere el par de claves: se resuelve al validar.
const testKeys: JWTVerifyGetKey = (header, token) => keys(header, token);

describe('GET /session (integración)', () => {
  const app = createApp({ auth: { runtimeClient: runtime, keys: testKeys } });

  it('el cliente de la API no es superuser ni tiene BYPASSRLS', async () => {
    const [role] = await runtime.$queryRaw<{ rolsuper: boolean; rolbypassrls: boolean }[]>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `;
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it('con el club propio responde 200 y no incluye el email', async () => {
    const response = await request(app)
      .get('/session')
      .set('Authorization', `Bearer ${await sign(authA)}`)
      .set('X-Organization-Id', orgA);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ organizationId: orgA, role: 'OWNER' });
    expect(JSON.stringify(response.body)).not.toContain('@');
    expect(JSON.stringify(response.body)).not.toContain('Club');
  });

  it('rechaza el club ajeno y una membresía dada de baja', async () => {
    const foreign = await request(app)
      .get('/session')
      .set('Authorization', `Bearer ${await sign(authA)}`)
      .set('X-Organization-Id', orgB);
    const removed = await request(app)
      .get('/session')
      .set('Authorization', `Bearer ${await sign(authC)}`)
      .set('X-Organization-Id', orgA);

    expect(foreign.status).toBe(403);
    expect(foreign.body).toEqual({ error: 'Sin acceso' });
    expect(removed.status).toBe(403);
    expect(JSON.stringify(foreign.body)).not.toContain('Club');
    expect(JSON.stringify(removed.body)).not.toContain('@');
  });

  it('con el rol de migraciones responde 503 y no devuelve datos del club', async () => {
    const privileged = createApp({ auth: { runtimeClient: admin, keys: testKeys } });
    const response = await request(privileged)
      .get('/session')
      .set('Authorization', `Bearer ${await sign(authA)}`)
      .set('X-Organization-Id', orgA);

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ error: 'El servicio no está disponible. Probá de nuevo en un minuto' });
    expect(JSON.stringify(response.body)).not.toContain(orgA);
    expect(JSON.stringify(response.body)).not.toContain('Club');
  });
});

describe('GET /api/v1/me/organizations (integración)', () => {
  const app = createApp({ auth: { runtimeClient: runtime, keys: testKeys } });

  it('lista solo los clubes del usuario del token, sin email', async () => {
    const response = await request(app)
      .get('/api/v1/me/organizations')
      .set('Authorization', `Bearer ${await sign(authA, `a-${suffix}@test.local`)}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ organizations: [{ id: orgA, name: 'Club A', role: 'OWNER', color: null }] });
    expect(JSON.stringify(response.body)).not.toContain('@');
    expect(JSON.stringify(response.body)).not.toContain(orgB);
  });

  it('no lista clubes de una membresía dada de baja', async () => {
    const response = await request(app)
      .get('/api/v1/me/organizations')
      .set('Authorization', `Bearer ${await sign(authC, `c-${suffix}@test.local`)}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ organizations: [] });
  });
});
