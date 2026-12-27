import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { adminClient, apiAs, createTokens, createUser, deleteOrganizations, runtimeClient, type TestUser } from '../../testing/helpers';

/** DNI obligatorio: alta, edición, socios viejos sin DNI y unicidad por club. */
const db = adminClient();
const runtime = runtimeClient();
let app: Express;
let owner: TestUser;
let userId: string;
const orgs: string[] = [];

async function club() {
  const org = await db.organization.create({ data: { name: 'DNI', slug: `dni-${randomUUID().slice(0, 12)}` } });
  orgs.push(org.id);
  await db.organizationMembership.create({ data: { organizationId: org.id, userId, role: 'OWNER' } });
  const category = await db.category.create({ data: { organizationId: org.id, name: 'Activo' } });
  return { orgId: org.id, category: category.id, api: apiAs(app, owner, org.id) };
}

beforeAll(async () => {
  const tokens = await createTokens();
  owner = await createUser(tokens, 'duena-dni');
  userId = (await db.user.create({ data: { authUserId: owner.authUserId, email: owner.email } })).id;
  app = createApp({ auth: { runtimeClient: runtime, keys: tokens.keys } });
});

afterAll(async () => {
  await deleteOrganizations(db, orgs);
  await db.user.deleteMany({ where: { id: userId } });
  await Promise.all([db.$disconnect(), runtime.$disconnect()]);
});

describe('DNI obligatorio', () => {
  it('se exige y se normaliza al crear; único por club y no entre clubes', async () => {
    const [a, b] = [await club(), await club()];
    const person = (dni?: string) => ({ firstName: 'Ana', lastName: 'Doc', categoryId: a.category, ...(dni === undefined ? {} : { dni }) });
    for (const dni of [undefined, '', '11.111.111', 'no tiene']) {
      await a.api.post('/accounts', { people: [person(dni)] }).expect(400);
    }
    expect(await db.account.count({ where: { organizationId: a.orgId } })).toBe(0);
    const created = await a.api.post('/accounts', { people: [person(' 30.111.222 ')] }).expect(201);
    await a.api.post(`/accounts/${created.body.id}/people`, person('30111222')).expect(409);
    await a.api.post(`/accounts/${created.body.id}/people`, person('AAB 123456')).expect(201);
    await b.api.post('/accounts', { people: [{ ...person('30111222'), categoryId: b.category }] }).expect(201);
  });

  it('quien ya estaba sin DNI se lista, se puede suspender y no se edita sin completarlo', async () => {
    const c = await club();
    const account = await db.account.create({ data: { organizationId: c.orgId, name: 'Vieja' } });
    const old = await db.person.create({
      data: { organizationId: c.orgId, accountId: account.id, categoryId: c.category, firstName: 'Vieja', lastName: 'Socia', joinedOn: new Date('2020-01-01') },
    });
    const listed = await c.api.get('/people/missing-dni').expect(200);
    expect(listed.body).toMatchObject({ total: 1, people: [{ id: old.id, accountName: 'Vieja', categoryName: 'Activo' }] });
    expect((await c.api.get(`/accounts/${account.id}`).expect(200)).body.people[0].missingDni).toBe(true);

    await c.api.patch(`/people/${old.id}`, { firstName: 'Otra' }).expect(400);
    await c.api.patch(`/people/${old.id}`, { dni: null }).expect(400);
    await c.api.patch(`/people/${old.id}`, { status: 'SUSPENDED' }).expect(200);
    await c.api.patch(`/people/${old.id}`, { firstName: 'Otra', dni: '28.000.111' }).expect(200);
    await c.api.patch(`/people/${old.id}`, { lastName: 'Editada' }).expect(200);
    expect((await c.api.get('/people/missing-dni')).body.total).toBe(0);
    expect((await db.person.findUniqueOrThrow({ where: { id: old.id } })).dni).toBe('28000111');
  });
});
