import { randomBytes, randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import type { Services } from '../../config/services';
import { readAuthEnv } from '../../config/auth';
import { createCrypto } from '../../infrastructure/crypto/crypto';
import { withMember } from '../../infrastructure/database/member';
import { createFakePayments } from '../../infrastructure/payments/fake';
import { adminClient, deleteOrganizations, GENEROUS_LIMITS, cookieHeader, runtimeClient, TEST_AUTH_SECRET } from '../../testing/helpers';
import { createIdentity, type Identity } from '../auth/identity';
import { hashInvitationToken } from './invitation-tokens';

/**
 * Cuenta del socio e invitaciones, de punta a punta contra Postgres real y la identidad
 * propia: quién ve qué, qué se puede llamar y qué hace cada link.
 */
const db = adminClient();
const runtime = runtimeClient();
const PASSWORD = `t-${randomBytes(12).toString('hex')}`;
const ORIGIN = 'http://localhost:5173';

let identity: Identity;
let app: Express;
const emails: string[] = [];
const orgIds: string[] = [];

const email = (name: string) => {
  const value = `${name}-${randomUUID().slice(0, 8)}@test.local`;
  emails.push(value);
  return value;
};

interface Session { email: string; jwt: string; authUserId: string }

async function login(address: string, password = PASSWORD): Promise<Session> {
  const res = await request(app).post('/api/auth/sign-in/email').set('Origin', ORIGIN).send({ email: address, password });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const jwt = await request(app).get('/api/auth/token').set('Cookie', cookieHeader(res));
  return { email: address, jwt: jwt.body.token, authUserId: res.body.user.id };
}

async function newAccount(name: string): Promise<Session> {
  const address = email(name);
  await identity.createUser({ email: address, password: PASSWORD, name });
  return login(address);
}

const as = (s: Session | null, orgId?: string) => {
  const req = (method: 'get' | 'post' | 'delete', path: string) => {
    const r = request(app)[method](`/api/v1${path}`);
    if (s) r.set('Authorization', `Bearer ${s.jwt}`);
    if (orgId) r.set('X-Organization-Id', orgId);
    return r;
  };
  return { get: (p: string) => req('get', p), post: (p: string, b: object = {}) => req('post', p).send(b), delete: (p: string) => req('delete', p) };
};

const accept = (token: string, password?: string, session?: Session) => {
  const r = request(app).post('/api/v1/public/invitations/accept');
  if (session) r.set('Authorization', `Bearer ${session.jwt}`);
  return r.send({ token, password });
};

interface Club {
  id: string;
  family: { accountId: string; titularId: string; childId: string; chargeId: string };
  other: { accountId: string; personId: string; chargeId: string };
}

async function seedClub(owner: Session, name: string): Promise<Club> {
  const created = await as(owner).post('/organizations', { name });
  expect(created.status).toBe(201);
  const id = created.body.id as string;
  orgIds.push(id);
  const category = await db.category.create({ data: { organizationId: id, name: 'Activo' } });
  const period = await db.billingPeriod.create({ data: { organizationId: id, year: 2026, month: 6, dueDate: new Date('2026-06-10') } });
  const mk = async (label: string, people: string[], amount: bigint) => {
    const account = await db.account.create({ data: { organizationId: id, name: `Familia ${label}`, email: `${label}@familia.test`, phone: '221555000' } });
    const ids: string[] = [];
    for (const first of people) {
      ids.push((await db.person.create({
        data: { organizationId: id, accountId: account.id, categoryId: category.id, firstName: first, lastName: label, dni: `${Math.floor(Math.random() * 1e7) + 3e7}`, joinedOn: new Date('2026-01-01') },
      })).id);
    }
    const charge = await db.charge.create({
      data: { organizationId: id, accountId: account.id, billingPeriodId: period.id, type: 'FEE', concept: `Cuota ${label}`, amountCents: amount, dueDate: new Date('2026-06-10') },
    });
    return { accountId: account.id, ids, chargeId: charge.id };
  };
  const family = await mk(`Ruiz${randomUUID().slice(0, 4)}`, ['Ana', 'Beto'], 1_500_000n);
  const other = await mk(`Soto${randomUUID().slice(0, 4)}`, ['Carla'], 700_000n);
  const crypto = createCrypto(KEY)!;
  await db.paymentIntegration.create({
    data: {
      organizationId: id, provider: 'simulated', providerUserId: `fake-${id}`, accessTokenEnc: crypto.encrypt('fake', id), tokenExpiresAt: new Date(Date.now() + 365 * 86400_000),
      connectedByUserId: (await db.user.findFirstOrThrow({ where: { authUserId: owner.authUserId } })).id,
    },
  });
  return {
    id,
    family: { accountId: family.accountId, titularId: family.ids[0]!, childId: family.ids[1]!, chargeId: family.chargeId },
    other: { accountId: other.accountId, personId: other.ids[0]!, chargeId: other.chargeId },
  };
}

const KEY = randomBytes(32).toString('base64');
let ownerA: Session;
let ownerB: Session;
let clubA: Club;
let clubB: Club;

beforeAll(async () => {
  process.env.AUTH_BASE_URL = 'http://127.0.0.1:3100';
  process.env.AUTH_DATABASE_URL ??= 'postgresql://miclub_auth@localhost:55460/miclub_test';
  process.env.BETTER_AUTH_SECRET = TEST_AUTH_SECRET;
  const env = readAuthEnv()!;
  identity = createIdentity({ env, limits: GENEROUS_LIMITS });
  const services: Services = {
    client: runtime, crypto: createCrypto(KEY), payments: createFakePayments(ORIGIN, { client: runtime, crypto: createCrypto(KEY) }), ai: null, frontendUrl: ORIGIN, wakeWorker: () => undefined,
  };
  app = createApp({
    identityHandler: identity.handler, services,
    auth: { runtimeClient: runtime, keys: identity.keys, sessionAlive: (s) => identity.sessionAlive(s), identity, frontendUrl: ORIGIN },
  });
  ownerA = await newAccount('duena-a');
  ownerB = await newAccount('duena-b');
  clubA = await seedClub(ownerA, 'Club Atlético A');
  clubB = await seedClub(ownerB, 'Club Deportivo B');
});

// El tope de intentos por IP es de la base: cada caso arranca de cero para no depender del anterior.
afterEach(async () => {
  await db.$executeRawUnsafe("DELETE FROM auth.attempt_counter WHERE key LIKE 'inv:%'");
});

afterAll(async () => {
  await deleteOrganizations(db, orgIds);
  for (const table of ['session', 'account']) {
    await db.$executeRawUnsafe(`DELETE FROM auth."${table}" WHERE "userId" IN (SELECT id FROM auth."user" WHERE email = ANY($1))`, emails);
  }
  await db.$executeRawUnsafe('DELETE FROM auth.email_outbox WHERE to_email = ANY($1)', emails);
  await db.$executeRawUnsafe('DELETE FROM auth."user" WHERE email = ANY($1)', emails);
  await identity.close();
  await db.$disconnect();
  await runtime.$disconnect();
});

describe('personal administrativo: lo invita el dueño', () => {
  let adminA: Session;

  it('solo el dueño invita, el link sale solo para quien invitó y el token queda hasheado', async () => {
    const to = email('admin-a');
    // Un administrativo todavía no existe: un socio cualquiera no puede invitar a nadie.
    const stranger = await newAccount('curioso');
    expect((await as(stranger, clubA.id).post('/members/invitations', { email: to })).status).toBe(403);

    const res = await as(ownerA, clubA.id).post('/members/invitations', { email: to, permissions: ['members.view', 'people.invite'] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.permissions).toEqual(['members.view', 'people.invite']);
    expect(res.body.link).toContain('/invitacion#');
    const token = res.body.link.split('#')[1] as string;
    const row = await db.membershipInvitation.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(Buffer.from(row.tokenHash).equals(hashInvitationToken(token))).toBe(true);
    expect(row.tokenHash.length).toBe(32);
    expect(JSON.stringify(row)).not.toContain(token);

    // El link lo ve quien lo creó, no otro dueño.
    expect((await as(ownerA, clubA.id).get(`/members/invitations/${res.body.id}/link`)).body.link).toBe(res.body.link);
    expect((await as(ownerB, clubB.id).get(`/members/invitations/${res.body.id}/link`)).status).toBe(404);
    const listed = await as(ownerA, clubA.id).get('/members/invitations');
    expect(listed.body.invitations.map((i: { email: string }) => i.email)).toContain(to);
    expect(JSON.stringify(listed.body)).not.toContain(token);

    // Quien acepta define su contraseña.
    expect((await accept(token, 'corta')).status).toBe(400);
    const done = await accept(token, PASSWORD);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(done.body).toMatchObject({ kind: 'STAFF', organizationId: clubA.id, accountCreated: true });
    adminA = await login(to);
    // Entra con lo que el dueño tildó al invitar, y nada más.
    expect((await as(adminA, clubA.id).get('/access')).body).toMatchObject({ role: 'ADMIN', permissions: ['members.view', 'people.invite'] });
  });

  it('el link sirve una sola vez', async () => {
    const to = email('admin-reuso');
    const res = await as(ownerA, clubA.id).post('/members/invitations', { email: to });
    const token = res.body.link.split('#')[1] as string;
    const first = await accept(token, PASSWORD);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const again = await accept(token, PASSWORD);
    expect(again.status).toBe(404);
    expect((await request(app).post('/api/v1/public/invitations/preview').send({ token })).status).toBe(404);
  });

  it('dos aceptaciones simultáneas: una sola crea la cuenta y la otra no es un error 500', async () => {
    const to = email('admin-carrera');
    const res = await as(ownerA, clubA.id).post('/members/invitations', { email: to });
    const token = res.body.link.split('#')[1] as string;
    const results = await Promise.all([accept(token, PASSWORD), accept(token, PASSWORD), accept(token, PASSWORD)]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses, JSON.stringify(results.map((r) => r.body))).toEqual([201, 404, 404]);
    const memberships = await db.organizationMembership.count({ where: { organizationId: clubA.id, user: { email: to } } });
    expect(memberships).toBe(1);
  });

  it('vencida, revocada o inventada responden lo mismo', async () => {
    const mk = async (name: string) => {
      const res = await as(ownerA, clubA.id).post('/members/invitations', { email: email(name) });
      return { id: res.body.id as string, token: res.body.link.split('#')[1] as string };
    };
    const expired = await mk('vencida');
    await db.$executeRaw`UPDATE membership_invitations SET expires_at = now() - interval '1 minute' WHERE id = ${expired.id}::uuid`;
    const revoked = await mk('revocada');
    expect((await as(ownerA, clubA.id).delete(`/members/invitations/${revoked.id}`)).status).toBe(200);
    const bodies = [];
    for (const token of [expired.token, revoked.token, randomBytes(32).toString('base64url')]) {
      const res = await accept(token, PASSWORD);
      expect(res.status).toBe(404);
      bodies.push(res.body);
    }
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[2]).toEqual(bodies[0]);
  });

  it('un administrativo no invita personal, no ve otro club, y el dueño de otro club no invita al mío', async () => {
    expect((await as(adminA, clubA.id).post('/members/invitations', { email: email('x') })).status).toBe(403);
    expect((await as(adminA, clubB.id).get('/accounts')).status).toBe(403);
    expect((await as(adminA, clubA.id).get('/accounts')).status).toBe(200);
    const mine = await as(adminA, clubA.id).get('/accounts');
    expect(JSON.stringify(mine.body)).not.toContain(clubB.family.accountId);
    // La invitación de un club no se acepta como si fuera de otro: el club sale de la invitación, no del pedido.
    const res = await as(ownerB, clubB.id).post('/members/invitations', { email: email('de-b') });
    const done = await accept(res.body.link.split('#')[1], PASSWORD);
    expect(done.body.organizationId).toBe(clubB.id);
    expect((await as(adminA, clubB.id).get('/accounts')).status).toBe(403);
  });

  it('el administrativo invita socios, pero solo de su club', async () => {
    const to = email('socio-ana');
    const own = await as(adminA, clubA.id).post(`/people/${clubA.family.titularId}/invitations`, { email: to, relation: 'TITULAR' });
    expect(own.status, JSON.stringify(own.body)).toBe(201);
    // La persona de otro club no existe para este administrativo.
    const foreign = await as(adminA, clubA.id).post(`/people/${clubB.family.titularId}/invitations`, { email: email('ajeno') });
    expect(foreign.status).toBe(404);
    // Otro club con la persona de A.
    const cross = await as(ownerB, clubB.id).post(`/people/${clubA.family.titularId}/invitations`, { email: email('cruzado') });
    expect(cross.status).toBe(404);
  });
});

describe('límite de intentos sobre las invitaciones', () => {
  it('adivinar tokens se corta por IP', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 25; i++) {
      statuses.push((await request(app).post('/api/v1/public/invitations/preview').send({ token: randomBytes(32).toString('base64url') })).status);
    }
    expect(statuses.slice(0, 20).every((s) => s === 404)).toBe(true);
    expect(statuses.slice(20)).toEqual([429, 429, 429, 429, 429]);
  });
});

describe('cuenta del socio', () => {
  let socio: Session;
  let linkId: string;

  beforeAll(async () => {
    const to = email('socio-ruiz');
    const invited = await as(ownerA, clubA.id).post(`/people/${clubA.family.titularId}/invitations`, { email: to, relation: 'TITULAR' });
    expect(invited.status).toBe(201);
    // El mismo mail puede vincular también al hijo: la cuenta queda con dos personas de la familia.
    const child = await as(ownerA, clubA.id).post(`/people/${clubA.family.childId}/invitations`, { email: to, relation: 'TUTOR' });
    expect(child.status).toBe(201);
    const first = await accept(invited.body.link.split('#')[1], PASSWORD);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    socio = await login(to);
    const second = await accept(child.body.link.split('#')[1], undefined, socio);
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    expect(second.body.accountCreated).toBe(false);
  });

  it('ve sus personas, su cuenta corriente, sus cuotas y sus pagos', async () => {
    const people = await as(socio, clubA.id).get('/me/people');
    expect(people.status).toBe(200);
    expect(people.body.people.map((p: { firstName: string }) => p.firstName).sort()).toEqual(['Ana', 'Beto']);
    expect(JSON.stringify(people.body)).not.toMatch(/dni|birthDate/);

    const accounts = await as(socio, clubA.id).get('/me/accounts');
    expect(accounts.body.accounts).toHaveLength(1);
    expect(accounts.body.accounts[0]).toMatchObject({ id: clubA.family.accountId, debtCents: 1_500_000 });
    expect(JSON.stringify(accounts.body)).not.toMatch(/phone|email|221555000/);

    const statement = await as(socio, clubA.id).get(`/me/accounts/${clubA.family.accountId}/statement`);
    expect(statement.status).toBe(200);
    expect(statement.body.charges[0]).toMatchObject({ concept: expect.stringContaining('Cuota Ruiz') });
    expect((await as(socio, clubA.id).get(`/me/accounts/${clubA.family.accountId}/charges`)).body.charges).toHaveLength(1);
    expect((await as(socio, clubA.id).get(`/me/accounts/${clubA.family.accountId}/payments`)).body.payments).toEqual([]);
    expect((await as(socio, undefined).get('/me/member-clubs')).body.clubs.map((c: { id: string }) => c.id)).toEqual([clubA.id]);
  });

  it('con ids adivinados no ve a otro socio ni a otro club', async () => {
    const other = clubA.other.accountId;
    for (const path of ['statement', 'charges', 'payments']) {
      expect((await as(socio, clubA.id).get(`/me/accounts/${other}/${path}`)).status, path).toBe(404);
    }
    expect((await as(socio, clubA.id).get(`/me/accounts/${clubB.family.accountId}/statement`)).status).toBe(404);
    expect((await as(socio, clubA.id).get(`/me/accounts/${randomUUID()}/statement`)).status).toBe(404);
    // Con el club B en la cabecera, no tiene ningún vínculo: mismo 404.
    expect((await as(socio, clubB.id).get('/me/accounts')).status).toBe(404);
    expect((await as(socio, clubB.id).get('/me/people')).status).toBe(404);
    expect((await as(socio, clubB.id).post(`/me/accounts/${clubB.family.accountId}/checkout`)).status).toBe(404);
    expect((await as(socio, clubA.id).post(`/me/accounts/${other}/checkout`)).status).toBe(404);
  });

  it('no puede llamar rutas administrativas', async () => {
    for (const [method, path] of [['get', '/accounts'], ['get', '/categories'], ['get', '/dashboard'], ['get', '/billing-periods'], ['get', '/accounts/export.csv'], ['get', '/members'], ['get', '/members/invitations'], ['get', `/accounts/${clubA.family.accountId}`]] as const) {
      expect((await as(socio, clubA.id)[method](path)).status, path).toBe(403);
    }
    expect((await as(socio, clubA.id).post('/members/invitations', { email: email('z') })).status).toBe(403);
    expect((await as(socio, clubA.id).post(`/people/${clubA.other.personId}/invitations`, { email: email('z') })).status).toBe(403);
    expect((await as(socio, clubA.id).post(`/accounts/${clubA.family.accountId}/payments`, { amountCents: 1, method: 'CASH' }).set('Idempotency-Key', randomUUID())).status).toBe(403);
  });

  it('en la base, el rol del socio solo lee lo vinculado y no escribe ni ve datos sensibles', async () => {
    const user = await db.user.findFirstOrThrow({ where: { authUserId: socio.authUserId } });
    const visible = await withMember(clubA.id, user.id, async (tx) => ({
      accounts: (await tx.account.findMany({ select: { id: true } })).map((a) => a.id),
      people: (await tx.person.findMany({ select: { id: true } })).map((p) => p.id).sort(),
      charges: (await tx.charge.findMany({ select: { id: true } })).map((c) => c.id),
    }), runtime);
    expect(visible.accounts).toEqual([clubA.family.accountId]);
    expect(visible.people).toEqual([clubA.family.titularId, clubA.family.childId].sort());
    expect(visible.charges).toEqual([clubA.family.chargeId]);

    await expect(withMember(clubA.id, user.id, (tx) => tx.$queryRaw`SELECT dni FROM people`, runtime)).rejects.toThrow(/permission denied/);
    await expect(withMember(clubA.id, user.id, (tx) => tx.$queryRaw`SELECT phone FROM accounts`, runtime)).rejects.toThrow(/permission denied/);
    await expect(withMember(clubA.id, user.id, (tx) => tx.account.updateMany({ data: { name: 'x' } }), runtime)).rejects.toThrow(/permission denied/);
    await expect(withMember(clubA.id, user.id, (tx) => tx.charge.deleteMany({}), runtime)).rejects.toThrow(/permission denied/);
    await expect(withMember(clubA.id, user.id, (tx) => tx.$queryRaw`SELECT app_accept_invitation(${Buffer.alloc(32)}, ${randomUUID()}::uuid, 'a@b.c')`, runtime)).rejects.toThrow(/permission denied/);
    // Con el club B nunca ve nada, aunque la cuenta esté vinculada en A.
    const inB = await withMember(clubB.id, user.id, (tx) => tx.account.findMany({ select: { id: true } }), runtime);
    expect(inB).toEqual([]);
    // Sin cuenta de usuario fijada tampoco.
    await expect(withMember(clubA.id, 'no-es-uuid', async () => 1, runtime)).rejects.toThrow();
  });

  it('en la base, el socio no lee las notas, el autor ni el request_id de un pago, pero sí lo demás', async () => {
    const user = await db.user.findFirstOrThrow({ where: { authUserId: socio.authUserId } });
    const treasurer = await db.user.findFirstOrThrow({ where: { authUserId: ownerA.authUserId } });
    const secretNote = `nota interna ${randomUUID()}`;
    const payment = await db.payment.create({
      data: {
        organizationId: clubA.id, accountId: clubA.family.accountId, amountCents: 500_000n, method: 'CASH', paidAt: new Date(),
        notes: secretNote, recordedByUserId: treasurer.id, requestId: randomUUID(),
      },
    });
    try {
      const asMember = <T>(fn: (tx: Parameters<Parameters<typeof withMember>[2]>[0]) => Promise<T>) => withMember(clubA.id, user.id, fn, runtime);
      for (const column of ['notes', 'recorded_by_user_id', 'request_id']) {
        await expect(asMember((tx) => tx.$queryRawUnsafe(`SELECT ${column} FROM payments`)), column).rejects.toThrow(/permission denied/);
        await expect(asMember((tx) => tx.$queryRawUnsafe(`SELECT id FROM payments WHERE ${column} IS NOT NULL`)), `WHERE ${column}`).rejects.toThrow(/permission denied/);
      }
      await expect(asMember((tx) => tx.$queryRaw`SELECT * FROM payments`)).rejects.toThrow(/permission denied/);
      await expect(asMember((tx) => tx.payment.findMany())).rejects.toThrow(/permission denied/);

      // Lo que sí ve: lo de su pantalla.
      const rows = await asMember((tx) => tx.payment.findMany({
        select: { id: true, amountCents: true, currency: true, method: true, paidAt: true, externalReference: true, createdAt: true, accountId: true },
        orderBy: [{ paidAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      }));
      expect(rows.map((r) => r.id)).toEqual([payment.id]);

      // Y la pantalla sigue andando, sin ninguno de los tres datos.
      const listed = await as(socio, clubA.id).get(`/me/accounts/${clubA.family.accountId}/payments`);
      expect(listed.status, JSON.stringify(listed.body)).toBe(200);
      expect(listed.body.payments).toHaveLength(1);
      // Las líneas del recibo y lo que quedó a favor suman el total.
      const [paid] = listed.body.payments as { amountCents: number; creditCents: number; applied: { amountCents: number }[] }[];
      expect(paid!.applied.reduce((sum, a) => sum + a.amountCents, paid!.creditCents)).toBe(paid!.amountCents);
      expect(JSON.stringify(listed.body)).not.toContain(secretNote);
      expect(JSON.stringify(listed.body)).not.toContain(treasurer.id);
      const statement = await as(socio, clubA.id).get(`/me/accounts/${clubA.family.accountId}/statement`);
      expect(statement.status).toBe(200);
      expect(statement.body.payments).toHaveLength(1);
    } finally {
      // El ledger no se borra ni como dueño: la limpieza del test desactiva los triggers en su transacción.
      await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
        await tx.$executeRawUnsafe('DELETE FROM payments WHERE id = $1::uuid', payment.id);
      });
    }
  });

  it('en la base, el socio no lee quién emitió un período, quién ajustó un cargo ni quién creó o revocó un vínculo', async () => {
    const user = await db.user.findFirstOrThrow({ where: { authUserId: socio.authUserId } });
    const treasurer = await db.user.findFirstOrThrow({ where: { authUserId: ownerA.authUserId } });
    const reason = `ajuste ${randomUUID()}`;
    const adjustment = await db.chargeAdjustment.create({
      data: { organizationId: clubA.id, chargeId: clubA.family.chargeId, type: 'DISCOUNT', amountCents: 100_000n, reason, userId: treasurer.id },
    });
    const secretNote = `situación familiar ${randomUUID()}`;
    const scholarship = await db.chargeAdjustment.create({
      data: {
        organizationId: clubA.id, chargeId: clubA.family.chargeId, type: 'DISCOUNT', kind: 'SCHOLARSHIP', amountCents: 50_000n,
        reason: `Beca parcial (50 %): ${secretNote}`, userId: treasurer.id,
      },
    });
    try {
      const asMember = <T>(fn: (tx: Parameters<Parameters<typeof withMember>[2]>[0]) => Promise<T>) => withMember(clubA.id, user.id, fn, runtime);
      const hidden: [table: string, column: string][] = [
        ['charge_adjustments', 'user_id'],
        ['billing_periods', 'issued_by_user_id'],
        ['person_user_links', 'created_by_user_id'],
        ['person_user_links', 'revoked_by_user_id'],
        ['person_user_links', 'invitation_id'],
      ];
      for (const [table, column] of hidden) {
        await expect(asMember((tx) => tx.$queryRawUnsafe(`SELECT ${column} FROM ${table}`)), `${table}.${column}`).rejects.toThrow(/permission denied/);
        await expect(asMember((tx) => tx.$queryRawUnsafe(`SELECT 1 FROM ${table} WHERE ${column} IS NOT NULL`)), `WHERE ${table}.${column}`).rejects.toThrow(/permission denied/);
        await expect(asMember((tx) => tx.$queryRawUnsafe(`SELECT * FROM ${table}`)), `* ${table}`).rejects.toThrow(/permission denied/);
      }

      // Lo que sí ve: lo de su pantalla.
      const periods = await asMember((tx) => tx.billingPeriod.findMany({ select: { year: true, month: true, dueDate: true, status: true } }));
      expect(periods.length).toBeGreaterThan(0);
      const links = await asMember((tx) => tx.personUserLink.findMany({ where: { revokedAt: null }, select: { relation: true, personId: true } }));
      expect(links.length).toBeGreaterThan(0);

      // Y la pantalla sigue andando, con el ajuste pero sin quién lo hizo.
      const statement = await as(socio, clubA.id).get(`/me/accounts/${clubA.family.accountId}/statement`);
      expect(statement.status, JSON.stringify(statement.body)).toBe(200);
      expect(JSON.stringify(statement.body)).toContain(reason);
      expect(JSON.stringify(statement.body)).not.toContain(treasurer.id);
      // La beca se ve como beca, sin la nota interna del club.
      expect(JSON.stringify(statement.body)).toContain('Beca parcial (50 %)');
      expect(JSON.stringify(statement.body)).not.toContain(secretNote);
      expect((await as(socio, clubA.id).get('/me/people')).status).toBe(200);
    } finally {
      // El ledger no se borra ni como dueño: la limpieza del test desactiva los triggers en su transacción.
      await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
        await tx.$executeRawUnsafe('DELETE FROM charge_adjustments WHERE id = ANY($1::uuid[])', [adjustment.id, scholarship.id]);
      });
    }
  });

  it('inicia el pago de su cuenta con el flujo existente, y el link de pago sigue andando', async () => {
    const res = await as(socio, clubA.id).post(`/me/accounts/${clubA.family.accountId}/checkout`, { chargeIds: [clubA.family.chargeId] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.url).toContain('/pago-simulado');
    const again = await as(socio, clubA.id).post(`/me/accounts/${clubA.family.accountId}/checkout`);
    expect(again.body.url).toBe(res.body.url);
    const intent = await db.paymentIntent.findFirstOrThrow({ where: { accountId: clubA.family.accountId } });
    expect(intent.amountCents).toBe(1_500_000n);
    // No tocó el ledger.
    expect(await db.payment.count({ where: { accountId: clubA.family.accountId } })).toBe(0);
  });

  it('adelanta cuotas desde la app: ve las opciones y lo adelantado de su cuenta, nunca de otra', async () => {
    const category = await db.category.findFirstOrThrow({ where: { organizationId: clubA.id } });
    const user = await db.user.findFirstOrThrow({ where: { authUserId: ownerA.authUserId } });
    await db.categoryPrice.create({
      data: { organizationId: clubA.id, categoryId: category.id, amountCents: 900_000n, validFrom: new Date('2000-01-01'), createdByUserId: user.id },
    });
    const own = `/me/accounts/${clubA.family.accountId}`;
    const options = await as(socio, clubA.id).get(`${own}/advance-options`);
    expect(options.status, JSON.stringify(options.body)).toBe(200);
    const option = options.body.options[0];
    expect(option).toMatchObject({ amountCents: 1_800_000, status: 'AVAILABLE', personId: null });

    const advance = [{ year: option.year, month: option.month }];
    const started = await as(socio, clubA.id).post(`${own}/checkout`).send({ advance });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const intent = await db.paymentIntent.findFirstOrThrow({ where: { accountId: clubA.family.accountId }, orderBy: { createdAt: 'desc' } });
    // La deuda más la cuota adelantada, calculado por el servidor.
    expect(intent.amountCents).toBe(3_300_000n);

    const recorded = await as(ownerA, clubA.id).post(`/accounts/${clubA.family.accountId}/payments`)
      .send({ method: 'CASH', amountCents: 3_300_000, externalReference: randomUUID(), advance });
    expect(recorded.status, JSON.stringify(recorded.body)).toBe(201);
    const statement = await as(socio, clubA.id).get(`${own}/statement`);
    expect(statement.status, JSON.stringify(statement.body)).toBe(200);
    expect(statement.body.advances).toMatchObject([{ month: option.month, status: 'PENDING', heldCents: 1_800_000 }]);
    expect(statement.body.totals.advanceCents).toBe(1_800_000);
    expect(Object.keys(statement.body.advances[0]).sort()).toEqual([
      'amountCents', 'appliedCents', 'disciplineId', 'disciplineName', 'heldCents', 'id', 'month', 'paymentId',
      'personId', 'personName', 'priceFrozen', 'status', 'year',
    ]);
    const libreta = await as(socio, clubA.id).get(`${own}/libreta`);
    expect(libreta.body.advances).toHaveLength(1);
    expect((await as(socio, clubA.id).get(`/me/accounts/${clubA.other.accountId}/advance-options`)).status).toBe(404);
    // La deuda de la familia la usan las pruebas que siguen: se deshace el pago.
    const undone = await as(ownerA, clubA.id).post(`/accounts/${clubA.family.accountId}/payments/${recorded.body.payment.id}/reversal`, { reason: 'Prueba' });
    expect(undone.status, JSON.stringify(undone.body)).toBe(200);
  });

  it('datos para transferir: los cambia solo el dueño, quedan auditados y los ven los socios y el link de ese club', async () => {
    const cbu = '2850590940090418135201';
    const options = () => as(socio, clubA.id).get('/me/payment-options');
    expect((await options()).body).toEqual({ paymentMethod: { id: 'simulated', name: 'Pago simulado', ready: true }, transfer: null });

    const treasurer = await newAccount('tesorera');
    const invited = await as(ownerA, clubA.id).post('/members/invitations', { email: treasurer.email, permissions: ['club.settings', 'finance.view', 'debtors.notify'] });
    expect((await accept(invited.body.link.split('#')[1], undefined, treasurer)).status).toBe(201);
    const put = (who: Session, body: object) => request(app).put('/api/v1/transfer-details').set('Authorization', `Bearer ${who.jwt}`).set('X-Organization-Id', clubA.id).send(body);
    for (const who of [treasurer, ownerB, socio]) expect((await put(who, { alias: 'otro.alias', holder: 'X' })).status).toBe(403);
    expect((await put(ownerA, { cbu: cbu.replace(/1$/, '2'), holder: 'Club A' })).status).toBe(400);

    const first = { alias: 'club.a.cuotas', cbu, holder: 'Club A', notes: 'Mandá el comprobante a la sede' };
    expect((await put(ownerA, first)).body).toEqual({ transfer: first });
    expect((await put(ownerA, first)).status).toBe(200); // Sin cambios: no agrega otro registro.
    const second = { ...first, alias: 'club.a.nuevo' };
    await put(ownerA, second);
    const logs = await db.auditLog.findMany({ where: { organizationId: clubA.id, entity: 'transfer_details' }, orderBy: { createdAt: 'asc' } });
    expect(logs.map((l) => [l.before, l.after])).toEqual([[null, first], [first, second]]);
    expect(logs.every((l) => l.userId !== null)).toBe(true);

    expect((await options()).body.transfer).toEqual(second);
    expect((await as(treasurer, clubA.id).get('/transfer-details')).body.transfer).toEqual(second);
    expect((await as(socio, clubB.id).get('/me/payment-options')).status).toBe(404);
    expect((await as(ownerB, clubB.id).get('/transfer-details')).body.transfer).toBeNull();
    // El link de pago válido también los trae.
    const { messages } = (await as(treasurer, clubA.id).post('/collection-messages', { accountIds: [clubA.family.accountId] })).body;
    const link = await request(app).get(`/api/v1/public/pay/${messages[0].link.split('/').at(-1)}`);
    expect(link.body.transfer).toEqual(second);
    // Quitarlos es dejarlos vacíos: queda en la auditoría.
    expect((await put(ownerA, {})).body).toEqual({ transfer: null });
    expect((await options()).body.transfer).toBeNull();
  });

  it('el pago iniciado se consulta solo desde la cuenta propia, y sigue pendiente hasta que entra al ledger', async () => {
    const intent = await db.paymentIntent.findFirstOrThrow({ where: { accountId: clubA.family.accountId } });
    const res = await as(socio, clubA.id).get(`/me/accounts/${clubA.family.accountId}/checkout/${intent.id}`);
    expect(res.body).toEqual({ status: 'PENDING', receipt: null });
    expect((await as(socio, clubA.id).get(`/me/accounts/${clubA.other.accountId}/checkout/${intent.id}`)).status).toBe(404);
    expect((await as(socio, clubA.id).get(`/me/accounts/${clubA.family.accountId}/checkout/${randomUUID()}`)).status).toBe(404);
    // Desde la cuenta propia tampoco se ve el intento de otra.
    const foreign = await db.paymentIntent.create({ data: { organizationId: clubA.id, accountId: clubA.other.accountId, amountCents: 100n, provider: 'mercado_pago', status: 'PAID', expiresAt: new Date() } });
    expect((await as(socio, clubA.id).get(`/me/accounts/${clubA.family.accountId}/checkout/${foreign.id}`)).status).toBe(404);
  });

  it('el carnet lleva un código que no dice nada, y se muestra aunque deba', async () => {
    const { cards } = (await as(socio, clubA.id).get('/me/cards')).body as { cards: { firstName: string; code: string }[] };
    expect(cards.map((c) => c.firstName).sort()).toEqual(['Ana', 'Beto']);
    const saved = await db.person.findMany({ where: { accountId: clubA.family.accountId }, select: { cardCode: true } });
    expect(cards.map((c) => c.code).sort()).toEqual(saved.map((p) => p.cardCode).sort());
    expect(new Set(cards.map((c) => c.code)).size).toBe(2);
    expect(JSON.stringify(cards)).not.toMatch(/dni|birthDate|phone|debt/i);
    // En otro club, o sin vínculo, no hay carnets.
    expect((await as(socio, clubB.id).get('/me/cards')).status).toBe(404);
  });

  it('el equipo verifica el carnet; un socio, otro club y un código inventado reciben lo mismo', async () => {
    const codeOf = async (id: string) => (await db.person.findUniqueOrThrow({ where: { id } })).cardCode;
    const code = await codeOf(clubA.family.titularId);
    // La deuda de la familia es de la cuenta: se le atribuye a la persona adulta, no al chico.
    await db.person.update({ where: { id: clubA.family.titularId }, data: { birthDate: new Date('1980-01-01') } });
    await db.person.update({ where: { id: clubA.family.childId }, data: { birthDate: new Date('2014-05-01') } });
    const ok = await as(ownerA, clubA.id).get(`/cards/${code.replaceAll('-', '').toUpperCase()}`);
    expect(ok.status).toBe(200);
    // Exactamente esto: ni montos, ni DNI, ni teléfono, ni ids.
    expect(ok.body).toEqual({ firstName: 'Ana', lastName: expect.stringMatching(/^Ruiz/), categoryName: 'Activo', sports: [], suspended: false, upToDate: false, familyDebt: false, valid: true });

    // Un administrador sin ningún permiso también puede.
    const helper = await newAccount('portero');
    const invited = await as(ownerA, clubA.id).post('/members/invitations', { email: helper.email, permissions: [] });
    expect((await accept(invited.body.link.split('#')[1], undefined, helper)).status).toBe(201);
    expect((await as(helper, clubA.id).get(`/cards/${code}`)).body).toEqual(ok.body);
    expect((await as(helper, clubA.id).get('/accounts')).status).toBe(403);

    const refused = await Promise.all([
      as(ownerA, clubA.id).get(`/cards/${randomUUID()}`),
      as(ownerA, clubA.id).get('/cards/cualquier-cosa'),
      as(ownerA, clubA.id).get(`/cards/${await codeOf(clubB.family.titularId)}`),
      as(ownerB, clubB.id).get(`/cards/${code}`),
      as(ownerB, clubA.id).get(`/cards/${code}`),
      as(socio, clubA.id).get(`/cards/${code}`),
      as(socio, clubA.id).get(`/cards/${randomUUID()}`),
    ]);
    for (const res of refused) {
      expect(res.status).toBe(404);
      // `stack` solo viaja fuera de producción.
      expect({ ...res.body, stack: undefined }).toEqual({ error: 'Este carnet no corresponde a un socio de tu club' });
    }
    expect((await as(null, clubA.id).get(`/cards/${code}`)).status).toBe(401);
  });

  it('el carnet sigue al ledger: al día al anular la deuda, suspendido, y sin efecto con la baja', async () => {
    const { personId, accountId, chargeId } = clubA.other;
    const { cardCode } = await db.person.findUniqueOrThrow({ where: { id: personId } });
    const check = () => as(ownerA, clubA.id).get(`/cards/${cardCode}`);
    expect((await check()).body.upToDate).toBe(false);
    expect((await as(ownerA, clubA.id).post(`/charges/${chargeId}/adjustments`, { type: 'VOID', reason: 'Prueba del carnet' })).status).toBeLessThan(300);
    expect((await check()).body).toMatchObject({ upToDate: true, suspended: false });
    // Lo que todavía no venció no lo saca de estar al día.
    await db.charge.create({ data: { organizationId: clubA.id, accountId, type: 'EXTRAORDINARY', concept: 'Rifa', amountCents: 100_000n, dueDate: new Date(Date.now() + 10 * 86_400_000) } });
    expect((await check()).body.upToDate).toBe(true);
    await db.person.update({ where: { id: personId }, data: { status: 'SUSPENDED' } });
    expect((await check()).body.suspended).toBe(true);
    await db.person.update({ where: { id: personId }, data: { status: 'INACTIVE', leftOn: new Date() } });
    expect((await check()).status).toBe(404);
    await db.person.update({ where: { id: personId }, data: { status: 'ACTIVE', leftOn: null } });
  });

  it('«al día» es de cada persona: ni la deuda de la cuenta ni la de un hermano marcan a un chico', async () => {
    const { accountId, titularId, childId } = clubA.family;
    const check = async (id: string) => (await as(ownerA, clubA.id).get(`/cards/${(await db.person.findUniqueOrThrow({ where: { id } })).cardCode}`)).body;
    expect((await check(titularId)).upToDate).toBe(false);
    expect((await check(childId)).upToDate).toBe(true);
    const own = await db.charge.create({
      data: { organizationId: clubA.id, accountId, personId: childId, type: 'EXTRAORDINARY', concept: 'Torneo', amountCents: 100_000n, dueDate: new Date('2026-06-10') },
    });
    expect((await check(childId)).upToDate).toBe(false);
    await as(ownerA, clubA.id).post(`/charges/${own.id}/adjustments`, { type: 'VOID', reason: 'Prueba del carnet' });
    expect((await check(childId)).upToDate).toBe(true);
  });

  it('sin fechas ni titular la deuda de la cuenta no marca a nadie, pero el equipo ve que la familia debe', async () => {
    const { titularId, childId } = clubA.family;
    const check = async (id: string) => (await as(ownerA, clubA.id).get(`/cards/${(await db.person.findUniqueOrThrow({ where: { id } })).cardCode}`)).body;
    const before = await db.person.findMany({ where: { id: { in: [titularId, childId] } }, select: { id: true, birthDate: true } });
    const links = await db.personUserLink.findMany({ where: { personId: { in: [titularId, childId] }, relation: 'TITULAR', revokedAt: null } });
    await db.person.updateMany({ where: { id: { in: [titularId, childId] } }, data: { birthDate: null } });
    await db.personUserLink.updateMany({ where: { id: { in: links.map((l) => l.id) } }, data: { relation: 'TUTOR' } });
    try {
      for (const id of [titularId, childId]) expect(await check(id)).toMatchObject({ upToDate: true, familyDebt: true, valid: true });
      // En cuanto alguien figura como titular, la deuda es suya y deja de ser de nadie.
      const by = (await db.user.findFirstOrThrow({ where: { authUserId: ownerA.authUserId } })).id;
      const link = await db.personUserLink.create({ data: { organizationId: clubA.id, personId: titularId, userId: by, relation: 'TITULAR' } });
      expect(await check(titularId)).toMatchObject({ upToDate: false, familyDebt: false });
      expect(await check(childId)).toMatchObject({ upToDate: true, familyDebt: false });
      await db.personUserLink.delete({ where: { id: link.id } });
    } finally {
      for (const p of before) await db.person.update({ where: { id: p.id }, data: { birthDate: p.birthDate } });
      await db.personUserLink.updateMany({ where: { id: { in: links.map((l) => l.id) } }, data: { relation: 'TITULAR' } });
    }
  });

  it('el club decide si el carnet con deuda vale, y el cambio queda auditado', async () => {
    const { titularId, childId } = clubA.family;
    const valid = async (id: string) => (await as(ownerA, clubA.id).get(`/cards/${(await db.person.findUniqueOrThrow({ where: { id } })).cardCode}`)).body.valid;
    const mine = async () => Object.fromEntries((await as(socio, clubA.id).get('/me/cards')).body.cards.map((c: { personId: string; valid: boolean }) => [c.personId, c.valid]));
    expect(await valid(titularId)).toBe(true);
    const patch = (value: boolean) => request(app).patch('/api/v1/organization').set('Authorization', `Bearer ${ownerA.jwt}`).set('X-Organization-Id', clubA.id).send({ cardValidWithDebt: value });
    expect((await patch(false)).body.cardValidWithDebt).toBe(false);
    expect([await valid(titularId), await valid(childId)]).toEqual([false, true]);
    expect(await mine()).toEqual({ [titularId]: false, [childId]: true });
    const log = await db.auditLog.findFirstOrThrow({ where: { organizationId: clubA.id, entity: 'organization' }, orderBy: { createdAt: 'desc' } });
    expect([log.before, log.after]).toMatchObject([{ cardValidWithDebt: true }, { cardValidWithDebt: false }]);
    await patch(true);
    expect(await mine()).toEqual({ [titularId]: true, [childId]: true });
  });

  it('la verificación dice el deporte con la categoría por edad', async () => {
    const { childId } = clubA.family;
    const org = { organizationId: clubA.id };
    const by = (await db.user.findFirstOrThrow({ where: { authUserId: ownerA.authUserId } })).id;
    const futbol = await db.discipline.create({ data: { ...org, name: 'Fútbol' } });
    const liga = await db.league.create({ data: { ...org, disciplineId: futbol.id, name: 'Liga' } });
    const season = await db.season.create({ data: { ...org, year: 2026, startsOn: new Date('2026-01-01'), endsOn: new Date('2027-12-31') } });
    await db.categoryEquivalence.create({ data: { ...org, leagueId: liga.id, seasonId: season.id, name: 'Quinta', birthYearFrom: 2014, birthYearTo: 2014, status: 'CONFIRMED', confirmedAt: new Date(), confirmedByUserId: by } });
    await db.enrollment.create({ data: { ...org, personId: childId, disciplineId: futbol.id, leagueId: liga.id, startedOn: new Date('2026-03-01'), createdByUserId: by } });
    const { cards } = (await as(socio, clubA.id).get('/me/cards')).body as { cards: { personId: string; sports: string[]; code: string }[] };
    const card = cards.find((c) => c.personId === childId)!;
    expect(card.sports).toEqual(['Fútbol Quinta']);
    expect((await as(ownerA, clubA.id).get(`/cards/${card.code}`)).body.sports).toEqual(['Fútbol Quinta']);
  });

  it('es socio de dos clubes con la misma cuenta, y además puede ser personal administrativo', async () => {
    const invited = await as(ownerB, clubB.id).post(`/people/${clubB.family.titularId}/invitations`, { email: socio.email });
    expect(invited.status).toBe(201);
    // Quien tiene cuenta debe ingresar con ella: el link solo no alcanza.
    const anonymous = await accept(invited.body.link.split('#')[1], PASSWORD);
    expect(anonymous.status).toBe(401);
    const stranger = await newAccount('otra-persona');
    expect((await accept(invited.body.link.split('#')[1], undefined, stranger)).status).toBe(401);
    expect((await accept(invited.body.link.split('#')[1], undefined, socio)).status).toBe(201);

    const clubs = (await as(socio).get('/me/member-clubs')).body.clubs.map((c: { id: string }) => c.id).sort();
    expect(clubs).toEqual([clubA.id, clubB.id].sort());
    expect((await as(socio, clubB.id).get('/me/accounts')).body.accounts.map((a: { id: string }) => a.id)).toEqual([clubB.family.accountId]);

    // Además staff del club B.
    const staff = await as(ownerB, clubB.id).post('/members/invitations', { email: socio.email, permissions: ['members.view'] });
    expect((await accept(staff.body.link.split('#')[1], undefined, socio)).status).toBe(201);
    expect((await as(socio, clubB.id).get('/accounts')).status).toBe(200);
    expect((await as(socio, clubA.id).get('/accounts')).status).toBe(403);
    const orgs = await as(socio).get('/me/organizations');
    expect(orgs.body.organizations.map((o: { id: string }) => o.id)).toEqual([clubB.id]);
  });

  it('el administrativo revoca el vínculo y el socio pierde el acceso al instante', async () => {
    const access = await as(ownerA, clubA.id).get(`/people/${clubA.family.childId}/access`);
    expect(access.body.links).toHaveLength(1);
    linkId = access.body.links[0].id;
    expect((await as(socio, clubA.id).get('/me/people')).body.people).toHaveLength(2);
    expect((await as(ownerA, clubA.id).delete(`/person-links/${linkId}`)).status).toBe(200);
    expect((await as(socio, clubA.id).get('/me/people')).body.people.map((p: { firstName: string }) => p.firstName)).toEqual(['Ana']);
    // Nada se borró: el vínculo quedó con baja lógica.
    expect((await db.personUserLink.findUniqueOrThrow({ where: { id: linkId } })).revokedAt).not.toBeNull();
  });
});
