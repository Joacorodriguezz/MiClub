import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import path from 'node:path';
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

describe('DNI guardados antes con ceros o puntos', () => {
  it('la migración normaliza donde no hay choque y lista los que chocan sin tocarlos', async () => {
    const c = await club();
    const account = await db.account.create({ data: { organizationId: c.orgId, name: 'Ceros' } });
    const add = (firstName: string, dni: string) => db.person.create({
      data: { organizationId: c.orgId, accountId: account.id, categoryId: c.category, firstName, lastName: 'Cero', dni, joinedOn: new Date('2020-01-01') },
    });
    const [a, b, alone] = [await add('A', '07123456'), await add('B', '7123456'), await add('C', '08.222.333')];
    const sql = readFileSync(path.resolve(__dirname, '../../../prisma/migrations/20261230300400_dni_zeros_and_advance_release/migration.sql'), 'utf8');
    // Solo el UPDATE: las políticas de la migración se prueban al aplicar todas las migraciones desde cero.
    await db.$executeRawUnsafe(sql.slice(sql.indexOf('WITH compact'), sql.indexOf('DROP POLICY')).trim().replace(/;$/, ''));
    const dni = async (id: string) => (await db.person.findUniqueOrThrow({ where: { id } })).dni;
    expect([await dni(a.id), await dni(b.id), await dni(alone.id)]).toEqual(['07123456', '7123456', '8222333']);
    const listed = await c.api.get('/people/dni-conflicts').expect(200);
    expect(listed.body).toMatchObject({ total: 1, groups: [{ dni: '7123456', people: [{ id: a.id }, { id: b.id }] }] });
  });
});

describe('choque entre DNI guardados con distintos ceros', () => {
  it('no se puede crear ni editar para que haya un tercero', async () => {
    const c = await club();
    const account = await db.account.create({ data: { organizationId: c.orgId, name: 'Choque' } });
    const add = (firstName: string, dni: string) => db.person.create({
      data: { organizationId: c.orgId, accountId: account.id, categoryId: c.category, firstName, lastName: 'Cero', dni, joinedOn: new Date('2020-01-01') },
    });
    const first = await add('A', '08000001');
    await add('B', '008000001');
    const third = await c.api.post(`/accounts/${account.id}/people`, {
      firstName: 'C', lastName: 'Cero', categoryId: c.category, dni: '8000001',
    });
    expect(third.status, JSON.stringify(third.body)).toBe(409);
    const other = await add('D', '8333444');
    await c.api.patch(`/people/${other.id}`, { dni: '8.000.001' }).expect(409);
    // La ficha que ya chocaba se sigue pudiendo editar (el choque sigue listado, no se agranda).
    await c.api.patch(`/people/${first.id}`, { firstName: 'Ana', dni: '8000001' }).expect(200);
    expect(await db.person.count({ where: { organizationId: c.orgId } })).toBe(3);
  });
});

describe('la migración de DNI es atómica', () => {
  it('si falla antes de quitar la política temporal, no queda abierta', async () => {
    const sql = readFileSync(path.resolve(__dirname, '../../../prisma/migrations/20261230300400_dni_zeros_and_advance_release/migration.sql'), 'utf8');
    const statements = sql.replace(/--.*$/gm, '').trim();
    expect(statements.startsWith('BEGIN;')).toBe(true);
    expect(statements.endsWith('COMMIT;')).toBe(true);
    // El tramo hasta quitar la política, con un error antes del DROP: nada queda hecho.
    const head = statements.slice(0, statements.indexOf('DROP POLICY'));
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      await expect(client.query(`${head} SELECT 1/0; COMMIT;`)).rejects.toThrow(/division/);
      await client.query('ROLLBACK');
      const { rows } = await client.query("SELECT 1 FROM pg_policies WHERE policyname = 'people_dni_fix'");
      expect(rows).toHaveLength(0);
    } finally {
      await client.end();
    }
  });
});

