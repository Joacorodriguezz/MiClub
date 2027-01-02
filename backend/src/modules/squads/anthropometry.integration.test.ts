import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { todayInArgentina } from '../../shared/utils/dates';
import { adminClient, apiAs, createTokens, createUser, deleteOrganizations, runtimeClient, type TestUser, testDni } from '../../testing/helpers';
import { SITE_KEYS, SITES } from './anthropometry.service';

/** Antropometría contra Postgres real: permiso propio, alcance por plantel, reintentos, y los valores fuera de la auditoría. */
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
  await member('nutri', orgs.a, 'ADMIN', ['squad.view', 'measurements.manage', 'anthropometry.manage']);
  await member('viewer', orgs.a, 'ADMIN', ['squad.view', 'matches.edit', 'measurements.manage']);
  await member('other', orgs.a, 'ADMIN', ['squad.view', 'measurements.manage', 'anthropometry.manage']);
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
  await assign('nutri', [{ leagueId: league.first, category: 'Sub 13' }]).expect(200);
  await assign('viewer', [{ leagueId: league.first, category: 'Sub 13' }]).expect(200);
  await assign('other', [{ leagueId: league.first, category: 'Sub 15' }]).expect(200);
});

afterAll(async () => {
  await deleteOrganizations(db, [orgs.a, orgs.b].filter(Boolean));
  await db.user.deleteMany({ where: { id: { in: Object.values(users).map((u) => u.id) } } });
  await Promise.all([db.$disconnect(), runtime.$disconnect()]);
});

const take = (name: string, personId: string, values: object, changes: object = {}) =>
  as(name).post(`/squads/players/${personId}/anthropometry`, { requestId: randomUUID(), measuredOn: `${year - 1}-08-01`, values, ...changes });
const of = (name: string, personId: string) => as(name).get(`/squads/players/${personId}/anthropometry`);
const total = () => db.anthropometry.count({ where: { organizationId: orgs.a } });

describe('antropometría', () => {
  it('cada toma queda en la historia, y una anulada deja de verse sin borrarse', async () => {
    await take('nutri', id.Uno!, { tricepsFold: 102, waistGirth: 6230 }).expect(201);
    await take('nutri', id.Uno!, { tricepsFold: 95, humerusBreadth: 585, armSpan: 15200 }, { measuredOn: `${year - 1}-12-01` }).expect(201);
    const body = (await of('nutri', id.Uno!).expect(200)).body as { lastName: string; sessions: { id: string; takenBy: string; values: Record<string, number | null> }[] };
    expect(body.lastName).toBe('Uno');
    expect(body.sessions.map((s) => [s.values.tricepsFold, s.values.waistGirth, s.values.armSpan])).toEqual([[95, null, 15200], [102, 6230, null]]);
    expect(Object.keys(body.sessions[0]!.values)).toHaveLength(19);
    expect(body.sessions[0]!.takenBy).toBe(users.nutri!.email);

    const voided = await Promise.all([1, 2, 3].map(() => as('nutri').delete(`/anthropometry/${body.sessions[0]!.id}`)));
    expect(voided.map((r) => r.status).sort()).toEqual([200, 404, 404]);
    expect((await of('nutri', id.Uno!)).body.sessions).toHaveLength(1);
    expect(await total()).toBe(2);
    const log = await db.auditLog.findMany({ where: { organizationId: orgs.a, entity: 'anthropometry' } });
    expect(log.map((r) => r.action).sort()).toEqual(['create', 'create', 'void']);
    expect(JSON.stringify(log.map((r) => [r.before, r.after]))).not.toMatch(/Fold|Girth|102|6230/);
  });

  it('ver las mediciones no alcanza, y nadie llega a los de otro plantel', async () => {
    const row = await db.anthropometry.findFirstOrThrow({ where: { personId: id.Uno, voidedAt: null } });
    await of('viewer', id.Uno!).expect(403);
    await take('viewer', id.Uno!, { tricepsFold: 100 }).expect(403);
    await as('viewer').delete(`/anthropometry/${row.id}`).expect(403);
    await of('other', id.Uno!).expect(404);
    await take('other', id.Uno!, { tricepsFold: 100 }).expect(404);
    await as('other').delete(`/anthropometry/${row.id}`).expect(404);
    await take('nutri', id.Ajeno!, { tricepsFold: 100 }).expect(404);
    await of('owner', id.Ajeno!).expect(200);
    expect(await total()).toBe(2);
  });

  it('reenviar la misma toma no la duplica, y con otros datos no la pisa', async () => {
    const requestId = randomUUID();
    const sent = await Promise.all([1, 2, 3].map(() => take('nutri', id.Dos!, { calfFold: 80 }, { requestId })));
    expect(sent.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(new Set(sent.map((r) => r.body.id)).size).toBe(1);
    await take('nutri', id.Dos!, { calfFold: 81 }, { requestId }).expect(409);
    await take('nutri', id.Dos!, { calfFold: 80, hipGirth: 7000 }, { requestId }).expect(409);
    await take('nutri', id.Tres!, { calfFold: 80 }, { requestId }).expect(409);
    await take('nutri', id.Dos!, { calfFold: 80 }, { requestId, measuredOn: `${year - 1}-08-02` }).expect(409);
    expect(await db.anthropometry.count({ where: { organizationId: orgs.a, requestId } })).toBe(1);
    expect(await db.auditLog.count({ where: { organizationId: orgs.a, entity: 'anthropometry', entityId: id.Dos } })).toBe(1);
  });

  it('un dato imposible, sin nombre conocido o vacío no guarda nada', async () => {
    const before = await total();
    expect((await take('nutri', id.Dos!, { tricepsFold: 100, waistGirth: 62 }).expect(400)).body.error).toBe('Perímetro de cintura: está fuera de lo posible');
    await take('nutri', id.Dos!, { tricepsFold: 100.5 }).expect(400);
    await take('nutri', id.Dos!, { tricepsFold: 100, triceps: 100 }).expect(400);
    await take('nutri', id.Dos!, {}).expect(400);
    await take('nutri', id.Dos!, { tricepsFold: null }).expect(400);
    await take('nutri', id.Dos!, { tricepsFold: 100 }, { measuredOn: `${year + 1}-01-01` }).expect(400);
    await take('nutri', id.Dos!, { tricepsFold: 100 }, { requestId: undefined }).expect(400);
    expect(await total()).toBe(before);
  });

  it('la API y la base aceptan los mismos límites', async () => {
    const base = { organizationId: orgs.a, personId: id.Tres!, createdByUserId: users.owner!.id, measuredOn: new Date('2026-05-02') };
    const edge = (i: 0 | 1, delta: number) => Object.fromEntries(SITE_KEYS.map((k) => [k, SITES[k][i] + delta]));
    for (const i of [0, 1] as const) await take('nutri', id.Tres!, edge(i, 0)).expect(201);
    for (const k of SITE_KEYS) for (const [i, delta] of [[0, -1], [1, 1]] as const) {
      await expect(db.anthropometry.create({ data: { ...base, requestId: randomUUID(), [k]: SITES[k][i] + delta } })).rejects.toThrow(/anthropometries_values_check/);
    }
  });
});
