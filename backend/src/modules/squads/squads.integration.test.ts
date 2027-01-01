import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { withTenant } from '../../infrastructure/database/tenant';
import { todayInArgentina } from '../../shared/utils/dates';
import { adminClient, apiAs, createTokens, createUser, deleteOrganizations, runtimeClient, type TestUser, testDni } from '../../testing/helpers';

/** Planteles contra Postgres real: cada DT ve solo lo suyo, sin plata, y solo el dueño asigna. */
const db = adminClient();
const runtime = runtimeClient();
const year = Number(todayInArgentina().slice(0, 4));
let tokens: Awaited<ReturnType<typeof createTokens>>;
let app: Express;
const orgs = { a: '', b: '' };
const users: Record<string, TestUser & { id: string; membershipId: string }> = {};
const league = { first: '', second: '', other: '' };
let seasonId = '';

async function member(name: string, organizationId: string, role: 'OWNER' | 'ADMIN', permissions: string[] = []) {
  const user = await createUser(tokens, name);
  const row = await db.user.create({ data: { authUserId: user.authUserId, email: user.email } });
  const m = await db.organizationMembership.create({ data: { organizationId, userId: row.id, role } });
  await db.membershipPermission.createMany({ data: permissions.map((permission) => ({ organizationId, membershipId: m.id, permission })) });
  users[name] = { ...user, id: row.id, membershipId: m.id };
}

async function leagueIn(organizationId: string, season: string, name: string, categories: [string, number][]) {
  const discipline = await db.discipline.create({ data: { organizationId, name: `Fútbol ${name}` } });
  const row = await db.league.create({ data: { organizationId, disciplineId: discipline.id, name } });
  await db.categoryEquivalence.createMany({
    data: categories.map(([category, born]) => ({
      organizationId, leagueId: row.id, seasonId: season, name: category, birthYearFrom: born, birthYearTo: born,
      status: 'CONFIRMED' as const, confirmedAt: new Date(),
    })),
  });
  return { id: row.id, disciplineId: discipline.id };
}

async function player(l: { id: string; disciplineId: string }, lastName: string, born: number, extra: object = {}) {
  const organizationId = orgs.a;
  const category = await db.category.findFirstOrThrow({ where: { organizationId } });
  const account = await db.account.create({ data: { organizationId, name: lastName } });
  const person = await db.person.create({
    data: {
      organizationId, accountId: account.id, categoryId: category.id, firstName: 'Leo', lastName, dni: testDni(), birthDate: new Date(Date.UTC(born, 4, 5)),
      joinedOn: new Date('2026-01-01'), emergencyName: 'Marta', emergencyRelation: 'Madre', emergencyPhone: '221 555-0000', ...extra,
    },
  });
  await db.enrollment.create({
    data: { organizationId, personId: person.id, disciplineId: l.disciplineId, leagueId: l.id, startedOn: new Date('2026-01-01'), position: 'Arquero', createdByUserId: users.owner!.id },
  });
  return person.id;
}

const as = (name: string, org = orgs.a) => apiAs(app, users[name]!, org);
const assign = (name: string, squads: object[], by = 'owner') => as(by).put(`/members/${users[name]!.membershipId}/squads`, { squads });
const names = (body: { squads: { leagueName: string; category: string | null }[] }) => body.squads.map((s) => `${s.leagueName}/${s.category}`);
const playersOf = (name: string, leagueId: string, category?: string) =>
  as(name).get(`/squads/players?leagueId=${leagueId}${category ? `&category=${encodeURIComponent(category)}` : ''}`);

beforeAll(async () => {
  tokens = await createTokens();
  app = createApp({ auth: { runtimeClient: runtime, keys: tokens.keys } });
  for (const key of ['a', 'b'] as const) orgs[key] = (await db.organization.create({ data: { name: `Planteles ${key}`, slug: `squad-${randomUUID().slice(0, 12)}` } })).id;
  await member('owner', orgs.a, 'OWNER');
  await member('coach', orgs.a, 'ADMIN', ['squad.view']);
  await member('helper', orgs.a, 'ADMIN', ['squad.view']);
  await member('plain', orgs.a, 'ADMIN', ['members.view', 'finance.view']);
  await member('ownerB', orgs.b, 'OWNER');
  await db.category.create({ data: { organizationId: orgs.a, name: 'Activo' } });
  const dates = { startsOn: new Date(Date.UTC(year, 0, 1)), endsOn: new Date(Date.UTC(year, 11, 31)) };
  seasonId = (await db.season.create({ data: { organizationId: orgs.a, year, ...dates } })).id;
  const seasonB = await db.season.create({ data: { organizationId: orgs.b, year, ...dates } });
  const first = await leagueIn(orgs.a, seasonId, 'Liga A', [['Sub 13', 2014], ['Sub 15', 2012]]);
  const second = await leagueIn(orgs.a, seasonId, 'Liga B', [['Sub 13', 2013]]);
  const other = await leagueIn(orgs.b, seasonB.id, 'Liga ajena', [['Sub 13', 2014]]);
  Object.assign(league, { first: first.id, second: second.id, other: other.id });
  await player(first, 'Trece', 2014);
  await player(first, 'Quince', 2012);
  await player(first, 'Grande', 1990);
  await player(first, 'Baja', 2014, { status: 'INACTIVE', leftOn: new Date('2026-06-01') });
  await player(second, 'Otra', 2013);
});

afterAll(async () => {
  await deleteOrganizations(db, [orgs.a, orgs.b].filter(Boolean));
  await db.user.deleteMany({ where: { id: { in: Object.values(users).map((u) => u.id) } } });
  await Promise.all([db.$disconnect(), runtime.$disconnect()]);
});

describe('planteles', () => {
  it('sin asignaciones no ve a nadie; el dueño ve todos, y quienes quedaron sin categoría', async () => {
    expect((await as('coach').get('/squads').expect(200)).body).toEqual({ squads: [] });
    await playersOf('coach', league.first, 'Sub 13').expect(404);
    expect(names((await as('owner').get('/squads').expect(200)).body)).toEqual(['Liga A/Sub 13', 'Liga A/Sub 15', 'Liga A/null', 'Liga B/Sub 13']);
    expect((await playersOf('owner', league.first).expect(200)).body.players.map((p: { lastName: string }) => p.lastName)).toEqual(['Grande']);
  });

  it('ve solo su categoría de su liga, con posición y contacto de emergencia, sin DNI ni nada de la cuenta', async () => {
    await assign('coach', [{ leagueId: league.first, category: 'Sub 13' }]).expect(200);
    await assign('helper', [{ leagueId: league.first, category: 'Sub 13' }]).expect(200);
    const { body } = await as('coach').get('/squads').expect(200);
    expect(body.squads).toEqual([expect.objectContaining({ leagueId: league.first, category: 'Sub 13', players: 1 })]);
    const res = await playersOf('coach', league.first, 'sub 13').expect(200);
    expect(res.body.players).toEqual([{
      id: expect.any(String), firstName: 'Leo', lastName: 'Trece', birthDate: '2014-05-05', position: 'Arquero',
      emergencyName: 'Marta', emergencyRelation: 'Madre', emergencyPhone: '221 555-0000',
    }]);
    // Otra categoría, otra liga con el mismo nombre de categoría, los sin categoría y otro club.
    await playersOf('coach', league.first, 'Sub 15').expect(404);
    await playersOf('coach', league.second, 'Sub 13').expect(404);
    await playersOf('coach', league.first).expect(404);
    await playersOf('coach', league.other, 'Sub 13').expect(404);
    await as('coach', orgs.b).get('/squads').expect(403);
    // Con el permiso de DT no se llega al padrón, a las deudas ni a los pagos.
    for (const path of ['/people', '/accounts', '/debtors', '/home', '/dashboard', '/people/export.csv']) await as('coach').get(`${path}`).expect(403);
  });

  it('toda la liga incluye sus categorías y a quienes no tienen; quitarla rige al instante', async () => {
    await assign('coach', [{ leagueId: league.first, category: null }]).expect(200);
    expect(names((await as('coach').get('/squads')).body)).toEqual(['Liga A/Sub 13', 'Liga A/Sub 15', 'Liga A/null']);
    await playersOf('coach', league.first).expect(200);
    await assign('coach', []).expect(200);
    await playersOf('coach', league.first, 'Sub 13').expect(404);
    // Nada se borra: queda la historia y la auditoría.
    expect(await db.squadAssignment.count({ where: { membershipId: users.coach!.membershipId, revokedAt: { not: null } } })).toBe(2);
    expect(await db.auditLog.count({ where: { organizationId: orgs.a, entity: 'squad_assignments', entityId: users.coach!.membershipId } })).toBe(3);
  });

  it('la categoría sigue a cargo del DT al cambiar los años que cubre', async () => {
    await assign('coach', [{ leagueId: league.first, category: 'Sub 13' }]).expect(200);
    const row = await db.categoryEquivalence.findFirstOrThrow({ where: { leagueId: league.first, name: 'Sub 13' } });
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
      await tx.categoryEquivalence.update({ where: { id: row.id }, data: { birthYearFrom: 1990, birthYearTo: 1990 } });
    });
    expect((await playersOf('coach', league.first, 'Sub 13')).body.players.map((p: { lastName: string }) => p.lastName)).toEqual(['Grande']);
  });
});

describe('quién asigna', () => {
  it('solo el dueño, sobre alguien de su equipo y con ligas de su club', async () => {
    const mine = [{ leagueId: league.first, category: 'Sub 15' }];
    await assign('coach', mine, 'coach').expect(403);
    await assign('coach', mine, 'plain').expect(403);
    await assign('ownerB', mine).expect(404);
    await assign('owner', mine).expect(403);
    await assign('coach', [{ leagueId: league.other, category: 'Sub 13' }]).expect(400);
    await as('plain').get('/squads').expect(403);
    // Tampoco por la base, con el rol de la API.
    const sql = (actor: string) => withTenant(orgs.a, (tx) => tx.$queryRaw<{ r: string }[]>`
      SELECT app_set_squad_assignments(${users[actor]!.authUserId}::uuid, ${orgs.a}::uuid, ${users.coach!.membershipId}::uuid, ${JSON.stringify(mine)}::jsonb) AS r`, runtime);
    expect((await sql('coach'))[0]!.r).toBe('forbidden');
    expect((await sql('ownerB'))[0]!.r).toBe('forbidden');
    await expect(withTenant(orgs.a, (tx) => tx.squadAssignment.create({
      data: { organizationId: orgs.a, membershipId: users.coach!.membershipId, leagueId: league.first },
    }), runtime)).rejects.toThrow();
    expect((await as('owner').get(`/members/${users.coach!.membershipId}/squads`)).body.squads).toEqual([{ leagueId: league.first, category: 'Sub 13' }]);
  });

  it('un club no lee las asignaciones de otro (RLS)', async () => {
    expect(await withTenant(orgs.b, (tx) => tx.squadAssignment.count(), runtime)).toBe(0);
    expect(await runtime.squadAssignment.count().catch(() => 0)).toBe(0);
    expect(await withTenant(orgs.a, (tx) => tx.squadAssignment.count(), runtime)).toBeGreaterThan(0);
  });

  it('quien sale del equipo pierde sus planteles, aunque después vuelva', async () => {
    await as('owner').delete(`/members/${users.helper!.membershipId}`).expect(200);
    await as('helper').get('/squads').expect(403);
    expect(await db.squadAssignment.count({ where: { membershipId: users.helper!.membershipId, revokedAt: null } })).toBe(0);
  });
});
