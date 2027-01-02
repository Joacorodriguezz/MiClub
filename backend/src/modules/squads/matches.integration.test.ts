import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { todayInArgentina } from '../../shared/utils/dates';
import { adminClient, apiAs, createTokens, createUser, deleteOrganizations, runtimeClient, type TestUser, testDni } from '../../testing/helpers';

/** Partidos contra Postgres real: alcance por plantel, minutos calculados y que dos personas no se pisen. */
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
  await member('coach', orgs.a, 'ADMIN', ['squad.view', 'matches.edit']);
  await member('viewer', orgs.a, 'ADMIN', ['squad.view']);
  await member('other', orgs.a, 'ADMIN', ['squad.view', 'matches.edit']);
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
  await as('owner').put(`/disciplines/${first.disciplineId}/match-rules`, { minutes: 60, starters: 2, maxSubstitutions: 3, reentry: false }).expect(200);
});

afterAll(async () => {
  await deleteOrganizations(db, [orgs.a, orgs.b].filter(Boolean));
  await db.user.deleteMany({ where: { id: { in: Object.values(users).map((u) => u.id) } } });
  await Promise.all([db.$disconnect(), runtime.$disconnect()]);
});

const header = { playedOn: `${year}-01-01`, opponent: 'Estrella', venue: 'AWAY', ownScore: null, opponentScore: null, minutes: 60, starters: 2, maxSubstitutions: 3, reentry: false };
const create = (name: string, changes: object = {}) => as(name).post('/squads/matches', { leagueId: league.first, category: 'Sub 13', ...header, ...changes });
const starter = (name: string, manualMinutes: number | null = null) => ({ personId: id[name], starter: true, manualMinutes });
const bench = (name: string) => ({ personId: id[name], starter: false, manualMinutes: null });
const save = (name: string, matchId: string, version: number, players: object[], substitutions: object[] = [], changes: object = {}) =>
  as(name).put(`/matches/${matchId}`, { ...header, ...changes, version, players, substitutions });
const list = (name: string, query = '') => as(name).get(`/squads/matches?leagueId=${league.first}&category=Sub%2013${query}`);

describe('partidos', () => {
  it('de crear el partido a los minutos de cada uno, con su corrección', async () => {
    expect((await list('coach').expect(200)).body).toMatchObject({ year, matches: [], totals: [], rules: { minutes: 60, starters: 2, maxSubstitutions: 3, reentry: false } });
    const matchId = (await create('coach').expect(201)).body.id as string;
    const open = (await as('coach').get(`/matches/${matchId}`).expect(200)).body;
    // Se puede citar solo a los propios.
    expect(open.candidates.map((c: { lastName: string }) => c.lastName)).toEqual(['Dos', 'Tres', 'Uno']);
    const saved = await save('coach', matchId, 1, [starter('Uno'), starter('Dos'), bench('Tres')], [{ minute: 40, outPersonId: id.Uno, inPersonId: id.Tres }], { ownScore: 2, opponentScore: 1 }).expect(200);
    expect(saved.body).toMatchObject({ version: 2, ownScore: 2, opponentScore: 1 });
    const minutes = (body: { players: { lastName: string; playedMinutes: number }[] }) => Object.fromEntries(body.players.map((p) => [p.lastName, p.playedMinutes]));
    expect(minutes(saved.body)).toEqual({ Uno: 40, Dos: 60, Tres: 20 });
    const fixed = await save('coach', matchId, 2, [starter('Uno', 35), starter('Dos'), bench('Tres')], [{ minute: 40, outPersonId: id.Uno, inPersonId: id.Tres }]).expect(200);
    expect(minutes(fixed.body)).toEqual({ Uno: 35, Dos: 60, Tres: 20 });

    const totals = (await list('coach')).body.totals as { personId: string; matches: number; minutes: number }[];
    expect(totals.find((t) => t.personId === id.Uno)).toEqual({ personId: id.Uno, matches: 1, minutes: 35 });
    const mine = (await as('coach').get(`/squads/players/${id.Tres}/matches`).expect(200)).body;
    expect(mine.matches).toEqual([expect.objectContaining({ opponent: 'Estrella', starter: false, played: true, playedMinutes: 20 })]);
    expect(await db.auditLog.count({ where: { organizationId: orgs.a, entity: 'match', entityId: matchId } })).toBe(3);

    // Sacar a alguien y volver a ponerlo no pierde ni duplica nada.
    await save('coach', matchId, 3, [starter('Uno')]).expect(200);
    const back = await save('coach', matchId, 4, [starter('Uno'), starter('Dos')]).expect(200);
    expect(minutes(back.body)).toEqual({ Uno: 60, Dos: 60 });
    expect(await db.matchPlayer.count({ where: { matchId } })).toBe(3);

    await as('coach').delete(`/matches/${matchId}`).expect(200);
    await as('coach').get(`/matches/${matchId}`).expect(404);
    expect((await list('coach')).body).toMatchObject({ matches: [], totals: [] });
    expect(await db.match.count({ where: { id: matchId } })).toBe(1);
  });

  it('reenviar el mismo formulario no duplica el partido, y dos anulaciones a la vez dejan una sola en la auditoría', async () => {
    const requestId = randomUUID();
    const sent = await Promise.all([create('coach', { requestId }), create('coach', { requestId }), create('coach', { requestId })]);
    expect(sent.map((r) => r.status)).toEqual([201, 201, 201]);
    const matchId = sent[0]!.body.id as string;
    expect((await create('coach', { requestId }).expect(201)).body.id).toBe(matchId);
    expect(new Set(sent.map((r) => r.body.id))).toEqual(new Set([matchId]));
    expect(await db.match.count({ where: { organizationId: orgs.a, requestId } })).toBe(1);
    const trail = (action: string) => db.auditLog.count({ where: { organizationId: orgs.a, entity: 'match', entityId: matchId, action } });
    expect(await trail('create')).toBe(1);
    // Con otros datos no se descartan en silencio.
    await create('coach', { requestId, opponent: 'Gimnasia' }).expect(409);

    const voided = await Promise.all([1, 2, 3].map(() => as('coach').delete(`/matches/${matchId}`)));
    expect(voided.map((r) => r.status).sort()).toEqual([200, 404, 404]);
    expect(await trail('void')).toBe(1);
  });

  it('nadie toca ni ve los partidos de un plantel ajeno, y sin permiso solo se miran', async () => {
    const matchId = (await create('coach').expect(201)).body.id as string;
    await as('viewer').get(`/matches/${matchId}`).expect(200);
    await create('viewer').expect(403);
    await save('viewer', matchId, 1, []).expect(403);
    await as('viewer').delete(`/matches/${matchId}`).expect(403);
    await as('other').get(`/matches/${matchId}`).expect(404);
    await save('other', matchId, 1, []).expect(404);
    await as('other').delete(`/matches/${matchId}`).expect(404);
    await list('other').expect(404);
    await create('other').expect(404);
    await create('coach', { category: 'Inventada' }).expect(404);
    await create('coach', { leagueId: league.other }).expect(404);
    await as('other').get(`/squads/players/${id.Uno}/matches`).expect(404);
    for (const outsider of ['Mayor', 'Ajeno']) {
      expect((await save('coach', matchId, 1, [starter(outsider)]).expect(400)).body.error).toMatch(/no es de tus planteles/);
    }
    // El dueño sí puede subir a uno de otra categoría, y el DT conserva la formación que le dejaron.
    await save('owner', matchId, 1, [starter('Mayor')]).expect(200);
    await save('coach', matchId, 2, [starter('Mayor'), starter('Uno')]).expect(200);
  });

  it('dos personas a la vez no se pisan, y una formación imposible no se guarda a medias', async () => {
    const matchId = (await create('coach').expect(201)).body.id as string;
    const results = await Promise.all([save('coach', matchId, 1, [starter('Uno')]), save('owner', matchId, 1, [starter('Dos')])]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const wrong = await save('coach', matchId, 2, [starter('Uno'), bench('Dos')], [{ minute: 61, outPersonId: id.Uno, inPersonId: id.Dos }]).expect(400);
    expect(wrong.body.error).toBe('El partido dura 60 minutos y hay un cambio en el 61');
    expect((await as('coach').get(`/matches/${matchId}`)).body).toMatchObject({ version: 2, substitutions: [] });
    await save('coach', matchId, 2, [], [], { ownScore: 1 }).expect(400);
  });

  it('un partido que no se jugó no suma, y cambiar las reglas no altera los ya cargados', async () => {
    const before = (await list('coach')).body.totals;
    const matchId = (await create('coach', { playedOn: `${year + 1}-12-31` }).expect(201)).body.id as string;
    await save('coach', matchId, 1, [starter('Uno')], [], { playedOn: `${year + 1}-12-31` }).expect(200);
    const next = (await list('coach', `&year=${year + 1}`).expect(200)).body;
    expect(next.matches).toHaveLength(1);
    expect(next.totals).toEqual([]);
    expect((await list('coach')).body.totals).toEqual(before);
    await as('coach').put(`/disciplines/${(await db.league.findUniqueOrThrow({ where: { id: league.first } })).disciplineId}/match-rules`, { minutes: 90, reentry: true }).expect(403);
    const disciplineId = (await db.league.findUniqueOrThrow({ where: { id: league.first } })).disciplineId;
    expect((await as('owner').put(`/disciplines/${disciplineId}/match-rules`, { minutes: null, starters: 6, maxSubstitutions: null, reentry: true }).expect(200)).body)
      .toEqual({ minutes: null, starters: 6, maxSubstitutions: null, reentry: true });
    expect((await as('coach').get(`/matches/${matchId}`)).body.minutes).toBe(60);
  });
});
