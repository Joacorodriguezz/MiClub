import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { todayInArgentina } from '../../shared/utils/dates';
import { adminClient, apiAs, createTokens, createUser, deleteOrganizations, runtimeClient, type TestUser, testDni } from '../../testing/helpers';

/** Mediciones contra Postgres real: permiso propio, alcance por plantel, y los valores fuera de la auditoría. */
const db = adminClient();
const runtime = runtimeClient();
const year = Number(todayInArgentina().slice(0, 4));
let tokens: Awaited<ReturnType<typeof createTokens>>;
let app: Express;
const orgs = { a: '', b: '' };
const users: Record<string, TestUser & { id: string; membershipId: string }> = {};
const league = { first: '', second: '', other: '' };
let seasonId = '';
const id: Record<string, string> = {};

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

beforeAll(async () => {
  tokens = await createTokens();
  app = createApp({ auth: { runtimeClient: runtime, keys: tokens.keys } });
  for (const key of ['a', 'b'] as const) orgs[key] = (await db.organization.create({ data: { name: `Planteles ${key}`, slug: `squad-${randomUUID().slice(0, 12)}` } })).id;
  await member('owner', orgs.a, 'OWNER');
  await member('coach', orgs.a, 'ADMIN', ['squad.view', 'measurements.manage']);
  await member('viewer', orgs.a, 'ADMIN', ['squad.view', 'matches.edit']);
  await member('other', orgs.a, 'ADMIN', ['squad.view', 'measurements.manage']);
  await db.category.create({ data: { organizationId: orgs.a, name: 'Activo' } });
  const dates = { startsOn: new Date(Date.UTC(year, 0, 1)), endsOn: new Date(Date.UTC(year, 11, 31)) };
  seasonId = (await db.season.create({ data: { organizationId: orgs.a, year, ...dates } })).id;
  const seasonB = await db.season.create({ data: { organizationId: orgs.b, year, ...dates } });
  const first = await leagueIn(orgs.a, seasonId, 'Liga A', [['Sub 13', 2014], ['Sub 15', 2012]]);
  const second = await leagueIn(orgs.a, seasonId, 'Liga B', [['Sub 13', 2013]]);
  const other = await leagueIn(orgs.b, seasonB.id, 'Liga ajena', [['Sub 13', 2014]]);
  Object.assign(league, { first: first.id, second: second.id, other: other.id });
  for (const [name, born] of [['Uno', 2014], ['Dos', 2014], ['Tres', 2014], ['Mayor', 2012]] as const) id[name] = await player(first, name, born);
  id.Ajeno = await player(second, 'Ajeno', 2013);
  await assign('coach', [{ leagueId: league.first, category: 'Sub 13' }]).expect(200);
  await assign('viewer', [{ leagueId: league.first, category: 'Sub 13' }]).expect(200);
  await assign('other', [{ leagueId: league.first, category: 'Sub 15' }]).expect(200);
});

afterAll(async () => {
  await deleteOrganizations(db, [orgs.a, orgs.b].filter(Boolean));
  await db.user.deleteMany({ where: { id: { in: Object.values(users).map((u) => u.id) } } });
  await Promise.all([db.$disconnect(), runtime.$disconnect()]);
});

const load = (name: string, rows: object[], changes: object = {}) =>
  as(name).post('/squads/measurements', { leagueId: league.first, category: 'Sub 13', measuredOn: `${year - 1}-08-01`, rows, ...changes });
const latest = (name: string) => as(name).get(`/squads/measurements?leagueId=${league.first}&category=Sub%2013`);

describe('mediciones', () => {
  it('se carga el plantel junto, una nueva no pisa la anterior y se ve la evolución', async () => {
    await load('coach', [{ personId: id.Uno, heightMm: 1482, weightG: 40300 }, { personId: id.Dos, heightMm: 1500 }]).expect(201);
    await load('coach', [{ personId: id.Uno, heightMm: 1510 }], { measuredOn: `${year - 1}-12-01` }).expect(201);
    const players = (await latest('coach').expect(200)).body.players as { lastName: string }[];
    expect(players.find((p) => p.lastName === 'Uno')).toMatchObject({ heightMm: 1510, heightOn: `${year - 1}-12-01`, weightG: 40300, weightOn: `${year - 1}-08-01` });
    expect(players.find((p) => p.lastName === 'Tres')).toMatchObject({ heightMm: null, heightOn: null, weightG: null, weightOn: null });
    const history = (await as('coach').get(`/squads/players/${id.Uno}/measurements`).expect(200)).body.measurements as { id: string; heightMm: number; takenBy: string }[];
    expect(history.map((m) => m.heightMm)).toEqual([1510, 1482]);
    expect(history[0]!.takenBy).toBe(users.coach!.email);

    await as('coach').delete(`/measurements/${history[0]!.id}`).expect(200);
    expect(((await latest('coach')).body.players as { lastName: string }[]).find((p) => p.lastName === 'Uno')).toMatchObject({ heightMm: 1482, heightOn: `${year - 1}-08-01` });
    expect(await db.bodyMeasurement.count({ where: { personId: id.Uno } })).toBe(2);
  });

  it('en la auditoría queda a quién y quién, sin la estatura ni el peso', async () => {
    const rows = await db.auditLog.findMany({ where: { organizationId: orgs.a, entity: 'body_measurement' } });
    expect(rows).toHaveLength(4);
    expect(JSON.stringify(rows.map((r) => [r.before, r.after]))).not.toMatch(/height|weight|1510|1482|40300/);
  });

  it('ver el plantel o cargar partidos no alcanza, y nadie llega a los de otro plantel', async () => {
    const measurement = await db.bodyMeasurement.findFirstOrThrow({ where: { personId: id.Dos } });
    await latest('viewer').expect(403);
    await load('viewer', [{ personId: id.Dos, heightMm: 1500 }]).expect(403);
    await as('viewer').get(`/squads/players/${id.Dos}/measurements`).expect(403);
    await latest('other').expect(404);
    await load('other', [{ personId: id.Dos, heightMm: 1500 }]).expect(404);
    await as('other').get(`/squads/players/${id.Dos}/measurements`).expect(404);
    await as('other').delete(`/measurements/${measurement.id}`).expect(404);
    await load('coach', [{ personId: id.Mayor, heightMm: 1500 }]).expect(400);
  });

  it('reenviar la misma carga no la duplica, y dos anulaciones a la vez dejan una sola en la auditoría', async () => {
    const requestId = randomUUID();
    const rows = [{ personId: id.Dos, heightMm: 1520 }, { personId: id.Tres, weightG: 41000 }];
    const counts = async () => [
      await db.bodyMeasurement.count({ where: { organizationId: orgs.a, requestId } }),
      await db.auditLog.count({ where: { organizationId: orgs.a, entity: 'body_measurement', action: 'create' } }),
    ];
    const [, before] = await counts();
    const sent = await Promise.all([1, 2, 3].map(() => load('coach', rows, { requestId })));
    expect(sent.map((r) => [r.status, r.body.saved])).toEqual([[201, 2], [201, 2], [201, 2]]);
    expect(await counts()).toEqual([2, before! + 2]);
    // Con otros datos, con uno más o con uno menos no se guarda nada a medias.
    for (const other of [[rows[0], { personId: id.Tres, weightG: 42000 }], [...rows, { personId: id.Uno, weightG: 41000 }], [rows[0]]]) {
      await load('coach', other as object[], { requestId }).expect(409);
    }
    expect(await counts()).toEqual([2, before! + 2]);

    const one = await db.bodyMeasurement.findFirstOrThrow({ where: { requestId, personId: id.Tres } });
    const voided = await Promise.all([1, 2, 3].map(() => as('coach').delete(`/measurements/${one.id}`)));
    expect(voided.map((r) => r.status).sort()).toEqual([200, 404, 404]);
    expect(await db.auditLog.count({ where: { organizationId: orgs.a, entity: 'body_measurement', entityId: id.Tres, action: 'void' } })).toBe(1);
  });

  it('un dato imposible no guarda nada del resto', async () => {
    const before = await db.bodyMeasurement.count({ where: { organizationId: orgs.a } });
    const good = { personId: id.Dos, heightMm: 1500 };
    expect((await load('coach', [good, { personId: id.Tres, heightMm: 15 }]).expect(400)).body.error).toBe('Estatura (fila 2): va entre 50 y 250 cm');
    await load('coach', [good, { personId: id.Tres }]).expect(400);
    await load('coach', [good, good]).expect(400);
    await load('coach', [good, { personId: id.Ajeno, heightMm: 1500 }]).expect(400);
    await load('coach', [good], { measuredOn: `${year + 1}-01-01` }).expect(400);
    await load('coach', []).expect(400);
    expect(await db.bodyMeasurement.count({ where: { organizationId: orgs.a } })).toBe(before);
  });
});
