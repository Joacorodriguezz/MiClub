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
  return { id: org.id, categoryId: type.id, account, charge };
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
  ids.category = one.categoryId;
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

  it('separa contacto propio, emergencia y cuenta; solo la ficha muestra la emergencia', async () => {
    const api = apiAs(app, owner, a);
    const payload = { phone: '000 0000 222', email: 'propio@example.invalid', emergencyName: 'Contacto Tercero', emergencyRelation: 'Tía', emergencyPhone: '000 0000 333' };
    const updated = await api.patch(`/people/${ids.Hijo}`, payload).expect(200);
    expect(updated.text).not.toContain('Contacto Tercero');
    expect(updated.text).not.toContain(payload.emergencyPhone);
    const child = (await api.get(`/people/${ids.Hijo}`).expect(200)).body;
    expect(child).toMatchObject({ phone: '221 555', ownPhone: payload.phone, ownEmail: payload.email, emergencyName: payload.emergencyName, emergencyRelation: payload.emergencyRelation, emergencyPhone: payload.emergencyPhone });
    expect((await api.get(`/people/${ids.Sola}`).expect(200)).body).toMatchObject({ sharesWith: [], phone: '221 555', ownPhone: null });
    await api.patch(`/people/${ids.Sola}`, { phone: '000 0000 444', email: 'sola@example.invalid' }).expect(200);
    const solo = (await api.get(`/people/${ids.Sola}`).expect(200)).body;
    expect(solo).toMatchObject({ phone: '221 555', ownPhone: '000 0000 444', ownEmail: 'sola@example.invalid' });
    const previousAccountId = child.accountId as string;
    await db.personUserLink.create({ data: { organizationId: a, personId: ids.Hijo, userId: users[1]!, relation: 'FAMILIAR' } });
    const temporary = await db.account.create({ data: { organizationId: a, name: 'Temporal' } });
    await api.patch(`/people/${ids.Hijo}`, { accountId: temporary.id }).expect(200);
    expect((await api.get(`/people/${ids.Hijo}`).expect(200)).body.ownPhone).toBe(payload.phone);
    await api.patch(`/people/${ids.Hijo}`, { accountId: previousAccountId }).expect(200);
    await api.patch(`/people/${ids.Sola}`, { emergencyName: 'Incompleto' }).expect(400);
    const paths = [
      '/people', '/accounts', `/accounts/${previousAccountId}`, '/debtors/families', '/home',
      '/people/dni-conflicts', '/people/missing-dni', '/people/export.csv', '/accounts/export.csv',
      `/people/${ids.Hijo}/enrollments`, `/people/${ids.Hijo}/libreta`,
    ];
    for (const path of paths) {
      const response = await api.get(path).expect(200);
      expect(response.text).not.toContain('Contacto Tercero');
      expect(response.text).not.toContain(payload.emergencyPhone);
    }
    for (const path of ['/me/people', '/me/accounts', '/me/cards', `/me/people/${ids.Hijo}/libreta`, `/me/accounts/${previousAccountId}/statement`]) {
      const response = await apiAs(app, viewer, a).get(path).expect(200);
      expect(response.text).not.toContain('Contacto Tercero');
      expect(response.text).not.toContain(payload.emergencyPhone);
    }
    await api.patch(`/people/${ids.Hijo}`, { emergencyName: payload.emergencyName, emergencyPhone: payload.emergencyPhone, emergencyRelation: 'Responsable' }).expect(200);
    const logs = JSON.stringify((await api.get('/audit-logs?limit=200').expect(200)).body.entries);
    expect(logs).not.toContain('Contacto Tercero');
    expect(logs).not.toContain(payload.emergencyPhone);
    const history = (await db.auditLog.findMany({ where: { organizationId: a, entity: 'person', entityId: ids.Hijo, action: 'update' }, orderBy: { createdAt: 'desc' } }))
      .find((entry) => JSON.stringify(entry).includes('"emergencyContact":"cambió"'));
    expect(history).toBeDefined();
    expect(history!.before).toMatchObject({ emergencyContact: 'cargado' });
    expect(history!.after).toMatchObject({ emergencyContact: 'cambió' });
    expect(JSON.stringify(history)).not.toContain('Contacto Tercero');
    expect(JSON.stringify(history)).not.toContain(payload.emergencyPhone);
    await apiAs(app, viewer, a).patch(`/people/${ids.Hijo}`, { emergencyName: 'Sin permiso' }).expect(403);
  });

  it('corrige la posición sin cerrar la inscripción y registra la auditoría', async () => {
    const api = apiAs(app, owner, a);
    const enrollment = await db.enrollment.findFirstOrThrow({ where: { organizationId: a, personId: ids.Sola, disciplineId: ids.futbol } });
    await api.patch(`/enrollments/${enrollment.id}/position`, { position: 'Arquera' }).expect(200);
    expect((await db.enrollment.findUniqueOrThrow({ where: { id: enrollment.id } })).endedOn).toBeNull();
    expect((await api.get(`/people/${ids.Sola}/enrollments`).expect(200)).body.enrollments.find((e: { id: string }) => e.id === enrollment.id).position).toBe('Arquera');
    expect(await db.auditLog.count({ where: { organizationId: a, entity: 'enrollment', entityId: enrollment.id, action: 'update-position' } })).toBe(1);
    await apiAs(app, viewer, a).patch(`/enrollments/${enrollment.id}/position`, { position: 'Defensora' }).expect(403);
  });

  it('Deudores, Inicio y el ledger dan lo mismo aunque compartan cuenta, y cuentan los mismos socios', async () => {
    const api = apiAs(app, owner, a);
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
    const [ledger] = await db.$queryRaw<{ cents: bigint }[]>`
      SELECT SUM(app_charge_outstanding(organization_id, id))::bigint AS cents FROM charges WHERE organization_id = ${a}::uuid AND due_date < ${today}::date`;
    const debtors = (await api.get('/debtors/families').expect(200)).body;
    const home = (await api.get('/home').expect(200)).body;
    expect(Number(ledger!.cents)).toBe(891);
    expect(debtors.totalOverdueCents).toBe(891);
    expect(debtors.tabs.all).toEqual({ families: 3, people: 4, overdueCents: 891 });
    expect(home.disciplines.reduce((sum: number, d: { overdueCents: number }) => sum + d.overdueCents, home.socialFee.overdueCents + home.accountCharges.overdueCents)).toBe(891);
    // Sola, Madre, Hijo y uno de los menores, que no se sabe cuál.
    expect([debtors.totalPeople, home.tasks.debtorPeople]).toEqual([4, 4]);
    // Quienes comparten cuenta son un solo renglón, con la deuda una sola vez.
    const rows = debtors.families as { overdueCents: number; members: { name: string }[] }[];
    expect(rows.map((f) => [f.overdueCents, f.members.map((m) => m.name.split(', ')[1]).sort()])).toEqual([[730, ['Hijo', 'Madre']], [150, ['Sola']], [11, ['Dos', 'Uno']]]);
  });

  it('Deudores filtra también por sin disciplina, tipo de socio, situación y DNI con puntos', async () => {
    const api = apiAs(app, owner, a);
    const found = async (query: string) => {
      const { body } = await api.get(`/debtors/families?${query}`).expect(200);
      return [body.families.map((f: { name: string }) => f.name).sort(), body.totalPeople];
    };
    expect(await found('withoutDiscipline=true')).toEqual([['Grupo'], 1]);
    expect(await found('memberStatus=ACTIVE')).toEqual([['Grupo', 'Solari'], 3]);
    expect(await found('memberStatus=SUSPENDED')).toEqual([[], 0]);
    expect(await found('search=40.000.000')).toEqual([['Solari'], 1]);
    const type = await db.category.findFirstOrThrow({ where: { organizationId: a } });
    expect(await found(`categoryId=${type.id}`)).toEqual([['Grupo', 'Solari'], 3]);
  });

  it('la cuenta de una sola persona lleva su nombre: al quedar solo y al corregirlo', async () => {
    const api = apiAs(app, owner, a);
    const type = await db.category.findFirstOrThrow({ where: { organizationId: a } });
    const person = (firstName: string, dni: string) => ({ firstName, lastName: 'Junta', categoryId: type.id, dni });
    const { body } = await api.post('/accounts', { people: [person('Eva', '41000001'), person('Leo', '41000002')] }).expect(201);
    const name = async () => (await db.account.findUniqueOrThrow({ where: { id: body.id } })).name;
    expect(await name()).toBe('Familia Junta');
    const [eva, leo] = await db.person.findMany({ where: { organizationId: a, accountId: body.id }, orderBy: { firstName: 'asc' } });
    await api.patch(`/people/${leo!.id}`, { status: 'INACTIVE' }).expect(200);
    expect(await name()).toBe('Junta, Eva');
    await api.patch(`/people/${eva!.id}`, { firstName: 'Eva María' }).expect(200);
    expect(await name()).toBe('Junta, Eva María');
    expect(await db.auditLog.count({ where: { organizationId: a, entity: 'account', entityId: body.id, action: 'update' } })).toBe(2);
    await api.patch(`/people/${eva!.id}`, { status: 'INACTIVE' }).expect(200);
  });

  it('un nombre de cuenta que eligió el club no se pisa', async () => {
    const api = apiAs(app, owner, a);
    const type = await db.category.findFirstOrThrow({ where: { organizationId: a } });
    const nameAfterLeaving = async (chosen: string, dni: number) => {
      const people = ['Rosa', 'Tito'].map((firstName, i) => ({ firstName, lastName: 'Los Pinos', categoryId: type.id, dni: String(dni + i) }));
      const { body } = await api.post('/accounts', { name: chosen, people }).expect(201);
      const [rosa, tito] = await db.person.findMany({ where: { organizationId: a, accountId: body.id }, orderBy: { firstName: 'asc' } });
      await api.patch(`/people/${tito!.id}`, { status: 'INACTIVE' }).expect(200);
      const { name } = await db.account.findUniqueOrThrow({ where: { id: body.id } });
      await api.patch(`/people/${rosa!.id}`, { status: 'INACTIVE' }).expect(200);
      return name;
    };
    expect(await nameAfterLeaving('Familia Los Pinos - paga la abuela', 42000001)).toBe('Familia Los Pinos - paga la abuela');
    expect(await nameAfterLeaving('Familia Otra', 42000011)).toBe('Familia Otra');
    expect(await nameAfterLeaving('Familia Los Pinos', 42000021)).toBe('Los Pinos, Rosa');
  });

  it('una inscripción que empieza mañana todavía no es vigente: ni en el padrón, ni en los filtros, ni en Deudores', async () => {
    const api = apiAs(app, owner, a);
    const tomorrow = new Date(new Date(`${todayInArgentina()}T00:00:00.000Z`).getTime() + 86_400_000);
    const league = await db.league.findFirstOrThrow({ where: { organizationId: a, disciplineId: ids.voley } });
    const next = await db.enrollment.create({ data: { organizationId: a, personId: ids.Madre!, disciplineId: ids.voley!, leagueId: league.id, startedOn: tomorrow, createdByUserId: users[0]! } });
    try {
      expect((await api.get(`/people/${ids.Madre}`).expect(200)).body.sports).toEqual([]);
      expect(names((await api.get(`/people?disciplineId=${ids.voley}`).expect(200)).body.people)).toEqual(['Sola']);
      expect(names((await api.get('/people?withoutDiscipline=true').expect(200)).body.people)).toContain('Madre');
      const { families } = (await api.get('/debtors/families?withoutDiscipline=true').expect(200)).body;
      const mother = families[0].members.find((m: { name: string }) => m.name.endsWith('Madre'));
      expect(mother.enrollments.map((e: { active: boolean }) => e.active)).toEqual([false, false]);
    } finally {
      await db.enrollment.delete({ where: { id: next.id } });
    }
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
    // El código del carnet, leído, dice si está al día: no viaja por ninguna respuesta del padrón.
    const child = (await api.get(`/people/${ids.Hijo}`).expect(200)).body;
    expect(child).toMatchObject({ debtCents: null, card: null });
    const { cardCode } = await db.person.findUniqueOrThrow({ where: { id: ids.Hijo! } });
    const { accountId } = child;
    for (const path of ['/people', `/people/${ids.Hijo}`, '/accounts', `/accounts/${accountId}`, `/people/${ids.Hijo}/enrollments`, '/people/dni-conflicts', '/people/missing-dni', '/people/export.csv']) {
      const { text } = await api.get(path).expect(200);
      expect(text, path).not.toContain(cardCode);
      expect(text, path).not.toMatch(/upToDate|"valid"/);
    }
    // Editar el padrón tampoco lo devuelve.
    const edited = await apiAs(app, owner, a).patch(`/people/${ids.Hijo}`, { firstName: 'Hijo' }).expect(200);
    expect(edited.text).not.toContain(cardCode);
    // La lista no se ordena por deuda: quien más debe no sale primero.
    const listed = (await api.get('/accounts').expect(200)).body.accounts as { name: string }[];
    expect(listed.map((x) => x.name)).toEqual(listed.map((x) => x.name).sort());
    await api.get('/accounts?status=IN_ARREARS').expect(403);
    for (const path of ['/debtors', '/debtors/families', '/home', '/accounts/export.csv', '/disciplines-summary', `/accounts/${accountId}/statement`, `/accounts/${accountId}/collection`, `/people/${ids.Hijo}/libreta`]) await api.get(path).expect(403);
    await api.get('/people/export.csv?status=IN_ARREARS').expect(403);
    await api.get('/people?status=IN_ARREARS').expect(403);
    const csv = (await api.get('/people/export.csv').expect(200)).text;
    expect(csv).toContain('Sola');
    expect(csv).not.toContain('Deuda');
  });

  it('oculta el código del carnet en auditorías históricas y no lo guarda en altas ni ediciones', async () => {
    const api = apiAs(app, owner, a);
    const historicalPerson = await db.person.findUniqueOrThrow({ where: { id: ids.Hijo! }, select: { cardCode: true } });
    await db.auditLog.create({
      data: {
        organizationId: a, userId: null, entity: 'person', entityId: ids.Hijo!, action: 'update',
        before: { nested: [{ cardCode: historicalPerson.cardCode, firstName: 'Antes' }] },
        after: { profile: { cardCode: historicalPerson.cardCode, firstName: 'Después' } },
      },
    });

    const created = await api.post('/accounts').send({ people: [{ firstName: 'Nueva', lastName: 'Prueba', categoryId: ids.category, dni: '41999991' }] }).expect(201);
    const newPerson = await db.person.findFirstOrThrow({ where: { accountId: created.body.id } });
    await api.patch(`/people/${newPerson.id}`, { firstName: 'Editada' }).expect(200);

    const { entries } = (await api.get('/audit-logs?limit=200').expect(200)).body;
    const serialized = JSON.stringify(entries);
    expect(serialized).not.toContain(historicalPerson.cardCode);
    expect(serialized).not.toContain(newPerson.cardCode);
    const personAudits = await db.auditLog.findMany({ where: { organizationId: a, entity: 'person', entityId: newPerson.id } });
    expect(personAudits).toHaveLength(2);
    expect(JSON.stringify(personAudits)).not.toContain(newPerson.cardCode);
  });

  it('un socio de baja que debe no está en el padrón, pero sí en Deudores y en Inicio', async () => {
    const api = apiAs(app, owner, a);
    await db.charge.create({ data: {
      organizationId: a, accountId: (await db.person.findUniqueOrThrow({ where: { id: ids.Fue! } })).accountId, personId: ids.Fue!,
      type: 'EXTRAORDINARY', concept: 'Cargo', amountCents: 5n, dueDate: past,
    } });
    expect(names((await api.get('/people').expect(200)).body.people)).not.toContain('Fue');
    const debtors = (await api.get('/debtors/families').expect(200)).body;
    expect(debtors.totalOverdueCents).toBe(896);
    expect(debtors.families.at(-1)).toMatchObject({ overdueCents: 5, members: [{ name: 'Baja, Fue', status: 'INACTIVE' }] });
    expect((await api.get('/home').expect(200)).body.tasks.debtorPeople).toBe(debtors.totalPeople);
    const only = (await api.get('/debtors/families?memberStatus=INACTIVE').expect(200)).body;
    expect([only.totalPeople, only.totalOverdueCents]).toEqual([1, 5]);
  });
});
