import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { adminClient, apiAs, createTokens, createUser, deleteOrganizations, runtimeClient, type TestUser } from '../../testing/helpers';
import { todayInArgentina } from '../../shared/utils/dates';

/** Padrón por persona: la deuda es de cada una, la del grupo no se suma dos veces, y sin permiso no viaja la plata. */
const db = adminClient();
const runtime = runtimeClient();
const orgs: string[] = [];
const users: string[] = [];
let app: Express;
let owner: TestUser;
let viewer: TestUser;
let a: string;
let b: string;
const ids: Record<string, string> = {};
const year = Number(todayInArgentina().slice(0, 4));
const past = new Date('2020-03-10');

async function club(name: string) {
  const org = await db.organization.create({ data: { name, slug: `padron-${randomUUID().slice(0, 12)}` } });
  orgs.push(org.id);
  const type = await db.category.create({ data: { organizationId: org.id, name: 'Activo' } });
  let dni = 40_000_000;
  const account = async (accountName: string, people: { firstName: string; birth?: string; status?: 'ACTIVE' | 'INACTIVE' }[]) => {
    const created = await db.account.create({ data: { organizationId: org.id, name: accountName, phone: '221 555' } });
    for (const p of people) {
      const person = await db.person.create({
        data: {
          organizationId: org.id, accountId: created.id, categoryId: type.id, firstName: p.firstName, lastName: accountName, dni: String(dni++),
          birthDate: p.birth ? new Date(p.birth) : null, joinedOn: past, status: p.status ?? 'ACTIVE',
        },
      });
      ids[p.firstName] = person.id;
    }
    return created.id;
  };
  const charge = (accountId: string, amount: number, person?: string) => db.charge.create({
    data: { organizationId: org.id, accountId, type: 'EXTRAORDINARY', concept: 'Cargo', amountCents: BigInt(amount), dueDate: past, personId: person ? ids[person] : null },
  });
  return { id: org.id, account, charge };
}

beforeAll(async () => {
  const tokens = await createTokens();
  owner = await createUser(tokens, 'duena-padron');
  viewer = await createUser(tokens, 'mira-padron');
  for (const u of [owner, viewer]) users.push((await db.user.create({ data: { authUserId: u.authUserId, email: u.email } })).id);
  app = createApp({ auth: { runtimeClient: runtime, keys: tokens.keys } });

  const one = await club('Padrón A');
  const other = await club('Padrón B');
  [a, b] = [one.id, other.id];
  await db.organizationMembership.create({ data: { organizationId: a, userId: users[0]!, role: 'OWNER' } });
  const member = await db.organizationMembership.create({ data: { organizationId: a, userId: users[1]!, role: 'ADMIN' } });
  await db.membershipPermission.create({ data: { organizationId: a, membershipId: member.id, permission: 'members.view' } });

  const solo = await one.account('Solari', [{ firstName: 'Sola', birth: `${year - 12}-05-01` }]);
  await one.charge(solo, 100, 'Sola');
  await one.charge(solo, 50);
  const group = await one.account('Grupo', [{ firstName: 'Madre', birth: '1980-01-01' }, { firstName: 'Hijo', birth: `${year - 10}-01-01` }]);
  await one.charge(group, 700, 'Hijo');
  await one.charge(group, 30);
  const minors = await one.account('Menores', [{ firstName: 'Uno', birth: `${year - 9}-01-01` }, { firstName: 'Dos', birth: `${year - 8}-01-01` }]);
  await one.charge(minors, 11);
  await one.account('Baja', [{ firstName: 'Fue', status: 'INACTIVE' }]);
  const foreign = await other.account('Ajeno', [{ firstName: 'Ajena', birth: '1990-01-01' }]);
  await other.charge(foreign, 999, 'Ajena');

  const [discipline, second] = [await db.discipline.create({ data: { organizationId: a, name: 'Fútbol' } }), await db.discipline.create({ data: { organizationId: a, name: 'Vóley' } })];
  const league = await db.league.create({ data: { organizationId: a, disciplineId: discipline.id, name: 'Regional' } });
  const league2 = await db.league.create({ data: { organizationId: a, disciplineId: second.id, name: 'Metro' } });
  const season = await db.season.create({ data: { organizationId: a, year, startsOn: new Date(`${year}-01-01`), endsOn: new Date(`${year}-12-31`) } });
  await db.categoryEquivalence.create({ data: { organizationId: a, leagueId: league.id, seasonId: season.id, name: 'Sub 12', birthYearFrom: year - 12, birthYearTo: year - 11, status: 'CONFIRMED', confirmedAt: new Date(), confirmedByUserId: users[0]! } });
  Object.assign(ids, { futbol: discipline.id, voley: second.id, regional: league.id });
  for (const [who, d, l, ended] of [['Sola', discipline, league, null], ['Sola', second, league2, null], ['Hijo', discipline, league, null], ['Madre', second, league2, past]] as const) {
    await db.enrollment.create({ data: { organizationId: a, personId: ids[who]!, disciplineId: d.id, leagueId: l.id, startedOn: past, endedOn: ended, createdByUserId: users[0]! } });
  }
});

afterAll(async () => {
  await deleteOrganizations(db, orgs);
  await db.user.deleteMany({ where: { id: { in: users } } });
  await Promise.all([db.$disconnect(), runtime.$disconnect()]);
});

type Row = { id: string; firstName: string; debtCents: number; sports: { disciplineName: string; category: string | null }[] };
const names = (people: Row[]) => people.map((p) => p.firstName).sort();

describe('padrón por persona', () => {
  it('una fila por persona de este club, cada una con lo suyo, y la suma es la deuda del club', async () => {
    const api = apiAs(app, owner, a);
    const { body } = await api.get('/people').expect(200);
    expect(body.total).toBe(5);
    expect(Object.fromEntries((body.people as Row[]).map((p) => [p.firstName, p.debtCents]))).toEqual({ Sola: 150, Madre: 30, Hijo: 700, Uno: 0, Dos: 0 });
    const accounts = (await api.get('/accounts').expect(200)).body.accounts as { debtCents: number }[];
    const unassigned = body.people.find((p: Row) => p.firstName === 'Uno').unassignedDebtCents;
    expect(unassigned).toBe(11);
    expect((body.people as Row[]).reduce((sum, p) => sum + p.debtCents, unassigned)).toBe(accounts.reduce((sum, x) => sum + x.debtCents, 0));
  });

  it('filtra por disciplina, categoría, sin disciplina, estado y baja', async () => {
    const api = apiAs(app, owner, a);
    const who = async (query: string) => names((await api.get(`/people?${query}`).expect(200)).body.people);
    expect(await who(`disciplineId=${ids.futbol}`)).toEqual(['Hijo', 'Sola']);
    expect(await who(`leagueId=${ids.regional}&category=sub%2012`)).toEqual(['Sola']);
    expect(await who(`disciplineId=${ids.futbol}&uncategorized=true`)).toEqual(['Hijo']);
    expect(await who('withoutDiscipline=true')).toEqual(['Dos', 'Madre', 'Uno']);
    expect(await who('status=IN_ARREARS')).toEqual(['Hijo', 'Madre', 'Sola']);
    expect(await who('status=UP_TO_DATE')).toEqual(['Dos', 'Uno']);
    expect(await who('memberStatus=INACTIVE')).toEqual(['Fue']);
    expect(await who('search=40.000.000')).toEqual(['Sola']);
    const sola = (await api.get('/people?search=sola').expect(200)).body.people[0] as Row;
    expect(sola.sports).toMatchObject([{ disciplineName: 'Fútbol', category: 'Sub 12' }, { disciplineName: 'Vóley', category: null }]);
    expect((await api.get('/people/sports').expect(200)).body.sports).toHaveLength(3);
  });

  it('la ficha dice con quién comparte la cuenta y cuánto debe el grupo, sin sumárselo', async () => {
    const api = apiAs(app, owner, a);
    const child = (await api.get(`/people/${ids.Hijo}`).expect(200)).body;
    expect(child).toMatchObject({ debtCents: 700, accountDebtCents: 730, sharesWith: [{ id: ids.Madre, firstName: 'Madre' }], card: { valid: true } });
    expect((await api.get(`/people/${ids.Sola}`).expect(200)).body).toMatchObject({ debtCents: 150, accountLevelCents: 50, accountDebtCents: 150, sharesWith: [] });
  });

  it('no muestra personas de otro club', async () => {
    const api = apiAs(app, owner, a);
    await api.get(`/people/${ids.Ajena}`).expect(404);
    expect((await api.get('/people?search=Ajena').expect(200)).body.total).toBe(0);
    await apiAs(app, owner, b).get('/people').expect(403);
  });

  it('con «Ver padrón» solo, no viaja ningún importe ni se puede filtrar por deuda', async () => {
    const api = apiAs(app, viewer, a);
    const { body } = await api.get('/people').expect(200);
    expect(body.people.every((p: Record<string, unknown>) => ['debtCents', 'overdueCents', 'monthsOwed', 'oldestDueDate', 'accountLevelCents', 'accountDebtCents', 'unassignedDebtCents'].every((k) => p[k] === null))).toBe(true);
    expect((await api.get(`/people/${ids.Hijo}`).expect(200)).body.debtCents).toBeNull();
    await api.get('/people?status=IN_ARREARS').expect(403);
    const csv = (await api.get('/people/export.csv').expect(200)).text;
    expect(csv).toContain('Sola');
    expect(csv).not.toContain('Deuda');
  });
});
