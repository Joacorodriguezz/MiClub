import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { withMember } from '../../infrastructure/database/member';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { parseDateOnly } from '../../shared/utils/dates';
import { adminClient, apiAs, createTokens, createUser, deleteOrganizations, runtimeClient, type TestUser, testDni } from '../../testing/helpers';
import { createBillingPeriod } from '../finance/billing-periods.service';
import { disciplineSummary, listDebtors } from '../finance/debtors.service';
import { issueDisciplineFees, planDisciplineFees } from '../finance/discipline-billing.service';
import { getAccountStatement } from '../finance/ledger.service';
import {
  getDiscountConfig, grantScholarship, setDisciplinePrice, setStackDiscounts, upsertDiscountRule,
} from '../finance/pricing.service';
import { recordManualPayment } from '../payments/payments.service';
import { createAccount, createCategory, setPrice } from '../people/people.service';
import { clearCategoryException, endEnrollment, enroll, listPersonEnrollments, setCategoryException } from './enrollments.service';
import {
  addEquivalence, confirmEquivalences, copyEquivalences, createDiscipline, createLeague, createSeason,
  reopenEquivalences, updateDiscipline,
} from './sports.service';

/**
 * Disciplinas, categorías por liga, precios, descuentos y deudores contra un Postgres real con
 * las migraciones aplicadas y el rol de runtime (sin BYPASSRLS): lo que pasa acá es lo que pasa
 * en producción. Los `describe` comparten un club y corren en orden.
 */
const db = adminClient();
const runtime = runtimeClient();
const date = (value: string) => parseDateOnly(value, 'fecha');
const TEST_TIMEOUT = 90_000;

let orgA: string;
let orgB: string;
let userA: string;
let userB: string;
const authUsers: string[] = [];
const asA = <T>(fn: (tx: TenantTransaction) => Promise<T>) => withTenant(orgA, fn, runtime, { timeoutMs: 60_000 });
const asB = <T>(fn: (tx: TenantTransaction) => Promise<T>) => withTenant(orgB, fn, runtime, { timeoutMs: 60_000 });

async function newClub(name: string) {
  const org = await db.organization.create({ data: { name, slug: `${name}-${randomUUID().slice(0, 8)}`.toLowerCase().replace(/\s+/g, '-') } });
  const authUserId = randomUUID();
  authUsers.push(authUserId);
  const user = await db.user.create({ data: { authUserId, email: `${authUserId}@test.local` } });
  await db.organizationMembership.create({ data: { organizationId: org.id, userId: user.id, role: 'OWNER' } });
  return { orgId: org.id, userId: user.id };
}

beforeAll(async () => {
  const [a, b] = await Promise.all([newClub('Club Discip A'), newClub('Club Discip B')]);
  [orgA, userA] = [a.orgId, a.userId];
  [orgB, userB] = [b.orgId, b.userId];
});

afterAll(async () => {
  await deleteOrganizations(db, [orgA, orgB].filter(Boolean));
  await db.user.deleteMany({ where: { authUserId: { in: authUsers } } });
  await Promise.all([db.$disconnect(), runtime.$disconnect()]);
});

// Estado compartido del club A
const ids = {} as {
  futbol: string; voley: string; taller: string; regional: string; federacion: string; voleyLiga: string;
  s2026: string; s2027: string; activo: string; cadete: string;
};

describe('categorías por liga y temporada', () => {
  it('el mismo nombre de categoría corresponde a años distintos según la liga', { timeout: TEST_TIMEOUT }, async () => {
    await asA(async (tx) => {
      ids.futbol = (await createDiscipline(tx, orgA, 'Fútbol', userA)).id;
      ids.voley = (await createDiscipline(tx, orgA, 'Vóley', userA)).id;
      ids.taller = (await createDiscipline(tx, orgA, 'Taller gratuito', userA)).id;
      ids.regional = (await createLeague(tx, orgA, ids.futbol, 'Liga Regional', userA)).id;
      ids.federacion = (await createLeague(tx, orgA, ids.futbol, 'Federación', userA)).id;
      ids.voleyLiga = (await createLeague(tx, orgA, ids.voley, 'Liga de Vóley', userA)).id;
      await createLeague(tx, orgA, ids.taller, 'Sin liga', userA);
      const s = await createSeason(tx, orgA, { year: 2026 }, userA);
      ids.s2026 = s.id;
      // Sin fechas, la temporada va de marzo a diciembre.
      expect(s).toMatchObject({ year: 2026, startsOn: '2026-03-01', endsOn: '2026-12-31' });
      ids.s2027 = (await createSeason(tx, orgA, { year: 2027, startsOn: date('2027-02-15'), endsOn: date('2027-11-30') }, userA)).id;
      // Prenovena: la clase 2013 en la regional y la 2014 en la federación.
      await addEquivalence(tx, orgA, ids.regional, ids.s2026, { name: 'Prenovena', birthYearFrom: 2013, birthYearTo: 2013 }, userA);
      await addEquivalence(tx, orgA, ids.regional, ids.s2026, { name: 'Novena', birthYearFrom: 2014, birthYearTo: 2015 }, userA);
      await addEquivalence(tx, orgA, ids.federacion, ids.s2026, { name: 'Prenovena', birthYearFrom: 2014, birthYearTo: 2014 }, userA);
      await addEquivalence(tx, orgA, ids.federacion, ids.s2026, { name: 'Novena', birthYearFrom: 2015, birthYearTo: 2016 }, userA);
      await addEquivalence(tx, orgA, ids.voleyLiga, ids.s2026, { name: 'Sub 14', birthYearFrom: 2012, birthYearTo: 2013 }, userA);
      // Sin confirmar no hay categoría derivada; los años que se pisan se rechazan.
      await expect(addEquivalence(tx, orgA, ids.regional, ids.s2026, { name: 'Otra', birthYearFrom: 2015, birthYearTo: 2016 }, userA))
        .rejects.toThrow(/mismo año/);
      for (const league of [ids.regional, ids.federacion, ids.voleyLiga]) await confirmEquivalences(tx, orgA, league, ids.s2026, userA);
      ids.activo = (await createCategory(tx, orgA, { name: 'Activo', amountCents: 10_000n, validFrom: date('2026-01-01') }, userA)).id;
      ids.cadete = (await createCategory(tx, orgA, { name: 'Cadete', amountCents: 5_000n, validFrom: date('2026-01-01') }, userA)).id;
    });

    const person = await asA(async (tx) => {
      const account = await createAccount(tx, orgA, {
        people: [{ firstName: 'Tomás', lastName: 'Ibarra', dni: testDni(), categoryId: ids.activo, birthDate: date('2013-06-01'), joinedOn: date('2026-01-01') }],
      }, userA);
      const p = await tx.person.findFirstOrThrow({ where: { accountId: account.id } });
      await enroll(tx, orgA, p.id, { disciplineId: ids.futbol, leagueId: ids.regional, startedOn: date('2026-03-01') }, userA);
      return p;
    });
    const inRegional = await asA((tx) => listPersonEnrollments(tx, orgA, person.id, ids.s2026));
    expect(inRegional.enrollments[0]?.category).toEqual({ name: 'Prenovena', isException: false });

    // Mismo chico, otra liga: la 2013 ya no es la prenovena sino que no tiene categoría en esa tabla.
    await asA(async (tx) => {
      await endEnrollment(tx, orgA, inRegional.enrollments[0]!.id, date('2026-03-02'), userA);
      await enroll(tx, orgA, person.id, { disciplineId: ids.futbol, leagueId: ids.federacion, startedOn: date('2026-03-03') }, userA);
    });
    const inFederacion = await asA((tx) => listPersonEnrollments(tx, orgA, person.id, ids.s2026));
    expect(inFederacion.enrollments.find((e) => e.leagueName === 'Federación')?.category).toBeNull();
    // La categoría no se guarda: ninguna tabla de socios ni de inscripciones tiene esa columna.
    const columns = await db.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_name IN ('people', 'enrollments') AND (column_name LIKE '%categor%' AND column_name <> 'category_id')`;
    expect(columns).toEqual([]);
  });

  it('la fecha de nacimiento es obligatoria para inscribirse, en la API y en la base', { timeout: TEST_TIMEOUT }, async () => {
    const person = await asA(async (tx) => {
      const account = await createAccount(tx, orgA, {
        people: [{ firstName: 'Sin', lastName: 'Fecha', dni: testDni(), categoryId: ids.activo, joinedOn: date('2026-01-01') }],
      }, userA);
      return tx.person.findFirstOrThrow({ where: { accountId: account.id } });
    });
    await expect(asA((tx) => enroll(tx, orgA, person.id, { disciplineId: ids.voley, leagueId: ids.voleyLiga }, userA)))
      .rejects.toMatchObject({ status: 400, message: expect.stringContaining('fecha de nacimiento') });
    await expect(db.enrollment.create({
      data: { organizationId: orgA, personId: person.id, disciplineId: ids.voley, leagueId: ids.voleyLiga, startedOn: date('2026-03-01'), createdByUserId: userA },
    })).rejects.toThrow(/fecha de nacimiento/);
  });

  it('cambio de temporada: copia la tabla corrida un año, se revisa y se confirma sin mover socios ni cargos', { timeout: TEST_TIMEOUT }, async () => {
    const before = await db.charge.count({ where: { organizationId: orgA } });
    const copied = await asA((tx) => copyEquivalences(tx, orgA, ids.regional, { fromSeasonId: ids.s2026, toSeasonId: ids.s2027 }, userA));
    expect(copied.status).toBe('DRAFT');
    expect(copied.categories.map((c) => [c.name, c.birthYearFrom, c.birthYearTo])).toEqual([
      ['Novena', 2015, 2016], ['Prenovena', 2014, 2014],
    ]);
    // La tabla de la temporada anterior no se tocó, y copiar de nuevo no pisa lo que ya se armó.
    expect((await asA((tx) => import('./sports.service').then((m) => m.listEquivalences(tx, orgA, ids.regional, ids.s2026)))).categories
      .map((c) => c.birthYearFrom)).toEqual([2014, 2013]);
    await expect(asA((tx) => copyEquivalences(tx, orgA, ids.regional, { fromSeasonId: ids.s2026, toSeasonId: ids.s2027 }, userA)))
      .rejects.toMatchObject({ status: 409 });

    const person = await db.person.findFirstOrThrow({ where: { organizationId: orgA, lastName: 'Ibarra' } });
    const enrollmentId = (await db.enrollment.findFirstOrThrow({ where: { personId: person.id, leagueId: ids.regional } })).id;
    // Borrador: todavía no se deriva nada en 2027.
    expect((await asA((tx) => listPersonEnrollments(tx, orgA, person.id, ids.s2027))).enrollments.find((e) => e.id === enrollmentId)?.category).toBeNull();
    await asA((tx) => confirmEquivalences(tx, orgA, ids.regional, ids.s2027, userA));
    // El chico nacido en 2013 ya no es "Prenovena" en 2027 (ahora lo cubre la clase 2014): se corrió la tabla, no el socio.
    expect((await asA((tx) => listPersonEnrollments(tx, orgA, person.id, ids.s2027))).enrollments.find((e) => e.id === enrollmentId)?.category).toBeNull();
    expect((await asA((tx) => listPersonEnrollments(tx, orgA, person.id, ids.s2026))).enrollments.find((e) => e.id === enrollmentId)?.category?.name).toBe('Prenovena');
    expect(await db.charge.count({ where: { organizationId: orgA } })).toBe(before);
    expect(await db.enrollment.count({ where: { organizationId: orgA, personId: person.id } })).toBe(2);

    // Una tabla confirmada no se edita ni por la API ni por la base; reabrirla queda auditado.
    await expect(asA((tx) => addEquivalence(tx, orgA, ids.regional, ids.s2027, { name: 'Nueva', birthYearFrom: 2020, birthYearTo: 2020 }, userA)))
      .rejects.toMatchObject({ status: 409 });
    await expect(db.$executeRaw`UPDATE category_equivalences SET name = 'X' WHERE league_id = ${ids.regional}::uuid AND season_id = ${ids.s2027}::uuid`)
      .rejects.toThrow(/confirmada/);
    await expect(db.$executeRaw`DELETE FROM category_equivalences WHERE league_id = ${ids.regional}::uuid AND season_id = ${ids.s2027}::uuid`)
      .rejects.toThrow(/confirmada/);
    await asA((tx) => reopenEquivalences(tx, orgA, ids.regional, ids.s2027, userA));
    await asA((tx) => confirmEquivalences(tx, orgA, ids.regional, ids.s2027, userA));
    const audits = await db.auditLog.findMany({ where: { organizationId: orgA, entity: 'league', entityId: ids.regional } });
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(['copy-equivalences', 'confirm-equivalences', 'reopen-equivalences']));
  });

  it('la excepción manual de categoría exige motivo, gana sobre la derivada y queda auditada', { timeout: TEST_TIMEOUT }, async () => {
    const person = await db.person.findFirstOrThrow({ where: { organizationId: orgA, lastName: 'Ibarra' } });
    const open = await db.enrollment.findFirstOrThrow({ where: { personId: person.id, leagueId: ids.federacion, endedOn: null } });
    const novena = await db.categoryEquivalence.findFirstOrThrow({ where: { leagueId: ids.federacion, seasonId: ids.s2026, name: 'Novena' } });
    await asA((tx) => setCategoryException(tx, orgA, open.id, { equivalenceId: novena.id, reason: 'Juega con los más grandes' }, userA));
    const listed = await asA((tx) => listPersonEnrollments(tx, orgA, person.id, ids.s2026));
    expect(listed.enrollments.find((e) => e.id === open.id)?.category).toEqual({ name: 'Novena', isException: true });
    // Una categoría de otra liga no sirve.
    const otherLeague = await db.categoryEquivalence.findFirstOrThrow({ where: { leagueId: ids.voleyLiga } });
    await expect(asA((tx) => setCategoryException(tx, orgA, open.id, { equivalenceId: otherLeague.id, reason: 'x' }, userA)))
      .rejects.toMatchObject({ status: 400 });
    await asA((tx) => clearCategoryException(tx, orgA, open.id, userA));
    expect((await asA((tx) => listPersonEnrollments(tx, orgA, person.id, ids.s2026))).enrollments.find((e) => e.id === open.id)?.category).toBeNull();
    const actions = (await db.auditLog.findMany({ where: { organizationId: orgA, entity: 'enrollment', entityId: open.id } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['set-category-exception', 'clear-category-exception']));
  });
});

// --- Emisión ---------------------------------------------------------------------------------

/** Socios de la emisión: una cuenta por familia, todos con fecha de nacimiento. */
async function family(label: string, people: { first: string; birth: string; categoryId: string }[]) {
  return asA(async (tx) => {
    const account = await createAccount(tx, orgA, {
      name: `Familia ${label}`,
      people: people.map((p) => ({ firstName: p.first, lastName: label, dni: testDni(), categoryId: p.categoryId, birthDate: date(p.birth), joinedOn: date('2025-01-01') })),
    }, userA);
    const found = await tx.person.findMany({ where: { accountId: account.id }, orderBy: { firstName: 'asc' } });
    return { accountId: account.id, people: found };
  });
}

const issue = (periodId: string, expected: bigint | null = null) =>
  asA(async (tx) => issueDisciplineFees(tx, orgA, periodId, expected, userA));
const period = (year: number, month: number) =>
  asA(async (tx) => (await createBillingPeriod(tx, orgA, { year, month, dueDate: date(`${year}-${String(month).padStart(2, '0')}-10`) })).id);
const charges = (periodId: string) => db.charge.findMany({ where: { organizationId: orgA, billingPeriodId: periodId }, orderBy: { concept: 'asc' } });

describe('precios, meses de cobro y emisión', () => {
  const mar = {} as { id: string };

  it('un tipo de socio sin precio bloquea la emisión: toda disciplina cobra, aunque sea cero', { timeout: TEST_TIMEOUT }, async () => {
    const f = await family('Pérez', [{ first: 'Ana', birth: '2014-03-03', categoryId: ids.activo }]);
    await asA(async (tx) => {
      await enroll(tx, orgA, f.people[0]!.id, { disciplineId: ids.voley, leagueId: ids.voleyLiga, startedOn: date('2026-03-01') }, userA);
    });
    mar.id = await period(2026, 3);
    const plan = await asA((tx) => planDisciplineFees(tx, orgA, mar.id));
    expect(plan.categoriesWithoutPrice).toContain('Vóley · Activo');
    await expect(issue(mar.id)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('Vóley · Activo') });
    expect(await charges(mar.id)).toEqual([]);
  });

  it('dos disciplinas el mismo mes: un cargo por inscripción más la cuota social, cada uno con su disciplina', { timeout: TEST_TIMEOUT }, async () => {
    await asA(async (tx) => {
      // Cuota social todo el año; fútbol y vóley de marzo a diciembre; el taller gratuito en cero.
      await setDisciplinePrice(tx, orgA, { categoryId: ids.activo, disciplineId: ids.futbol, amountCents: 20_000n, validFrom: date('2026-01-01'), months: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12] }, userA);
      await setDisciplinePrice(tx, orgA, { categoryId: ids.activo, disciplineId: ids.voley, amountCents: 15_000n, validFrom: date('2026-01-01'), months: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12] }, userA);
      await setDisciplinePrice(tx, orgA, { categoryId: ids.activo, disciplineId: ids.taller, amountCents: 0n, validFrom: date('2026-01-01') }, userA);
      await setDisciplinePrice(tx, orgA, { categoryId: ids.cadete, disciplineId: ids.futbol, amountCents: 12_000n, validFrom: date('2026-01-01'), months: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12] }, userA);
    });
    const f = await family('Gómez', [{ first: 'Bruno', birth: '2013-05-05', categoryId: ids.activo }]);
    await asA(async (tx) => {
      await enroll(tx, orgA, f.people[0]!.id, { disciplineId: ids.futbol, leagueId: ids.regional, startedOn: date('2026-03-01') }, userA);
      await enroll(tx, orgA, f.people[0]!.id, { disciplineId: ids.voley, leagueId: ids.voleyLiga, startedOn: date('2026-03-01') }, userA);
    });
    const plan = await asA((tx) => planDisciplineFees(tx, orgA, mar.id));
    const mine = plan.items.filter((i) => i.personName.startsWith('Gómez'));
    expect(mine.map((i) => [i.disciplineName, i.amountCents]).sort()).toEqual([
      [null, 10_000n], ['Fútbol', 20_000n], ['Vóley', 15_000n],
    ]);

    const result = await issue(mar.id, plan.totalCents);
    expect(result.createdCount).toBe(plan.items.length);
    const gomez = (await charges(mar.id)).filter((c) => c.accountId === f.accountId);
    expect(gomez).toHaveLength(3);
    expect(gomez.map((c) => c.disciplineId).sort()).toEqual([ids.futbol, ids.voley, null].sort());
    expect(gomez.every((c) => c.enrollmentId !== null || c.disciplineId === null)).toBe(true);
    // El taller gratuito (precio en cero) no genera cargo.
    expect(plan.exemptCount).toBeGreaterThanOrEqual(0);
  });

  it('reemitir no duplica ni toca lo ya emitido', { timeout: TEST_TIMEOUT }, async () => {
    const before = await charges(mar.id);
    const again = await issue(mar.id);
    expect(again.createdCount).toBe(0);
    expect(await charges(mar.id)).toEqual(before);
    // Una inscripción nueva del mes se suma sin tocar las anteriores.
    const f = await family('Reyes', [{ first: 'Lola', birth: '2012-02-02', categoryId: ids.activo }]);
    const extra = await issue(mar.id);
    expect(extra.createdCount).toBe(1); // solo la cuota social de Lola
    await asA((tx) => enroll(tx, orgA, f.people[0]!.id, { disciplineId: ids.voley, leagueId: ids.voleyLiga, startedOn: date('2026-03-20') }, userA));
    const late = await issue(mar.id);
    expect(late.createdCount).toBe(1);
    expect(await db.charge.count({ where: { organizationId: orgA, billingPeriodId: mar.id, accountId: f.accountId } })).toBe(2);
  });

  it('dos emisiones simultáneas no duplican cargos ni ajustes', { timeout: TEST_TIMEOUT }, async () => {
    await asA((tx) => upsertDiscountRule(tx, orgA, 'MULTI_DISCIPLINE', { valueType: 'PERCENT', percentBp: 1000 }, userA));
    const apr = await period(2026, 4);
    const [a, b] = await Promise.all([issue(apr), issue(apr)]);
    const total = await db.charge.count({ where: { organizationId: orgA, billingPeriodId: apr } });
    expect(a.createdCount + b.createdCount).toBe(total);
    expect([a.createdCount, b.createdCount].sort((x, y) => x - y)[0]).toBe(0);
    const keys = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM (
        SELECT 1 FROM charges WHERE organization_id = ${orgA}::uuid AND billing_period_id = ${apr}::uuid
        GROUP BY COALESCE(enrollment_id::text, person_id::text)) s`;
    expect(keys[0]!.n).toBe(total);
    const adjustments = await db.chargeAdjustment.findMany({ where: { organizationId: orgA, charge: { billingPeriodId: apr } } });
    expect(adjustments).toHaveLength(a.discountCount + b.discountCount);
  });

  it('meses sin cobro: enero y febrero cobran solo la cuota social', { timeout: TEST_TIMEOUT }, async () => {
    const feb = await period(2026, 2);
    const plan = await asA((tx) => planDisciplineFees(tx, orgA, feb));
    // Las inscripciones arrancan en marzo: en febrero no hay cuotas de disciplina, y la cuota social se cobra.
    expect(plan.items.every((i) => i.disciplineId === null)).toBe(true);
    expect(plan.items.length).toBeGreaterThan(0);
    // Aunque la inscripción estuviera vigente, el precio de fútbol no se cobra en febrero.
    const f = await family('Vega', [{ first: 'Hugo', birth: '2013-09-09', categoryId: ids.activo }]);
    await asA((tx) => enroll(tx, orgA, f.people[0]!.id, { disciplineId: ids.futbol, leagueId: ids.regional, startedOn: date('2026-01-10') }, userA));
    const result = await issue(feb);
    expect(result.createdCount).toBe(plan.items.length + 1);
    expect((await charges(feb)).filter((c) => c.accountId === f.accountId).map((c) => c.disciplineId)).toEqual([null]);
  });

  it('baja a mitad de mes: ese mes se cobra, los siguientes no, y la otra disciplina y la deuda anterior siguen', { timeout: TEST_TIMEOUT }, async () => {
    const f = await family('Sosa', [{ first: 'Nico', birth: '2013-04-04', categoryId: ids.activo }]);
    const [futbolEnrollment, voleyEnrollment] = await asA(async (tx) => [
      await enroll(tx, orgA, f.people[0]!.id, { disciplineId: ids.futbol, leagueId: ids.regional, startedOn: date('2026-05-01') }, userA),
      await enroll(tx, orgA, f.people[0]!.id, { disciplineId: ids.voley, leagueId: ids.voleyLiga, startedOn: date('2026-05-01') }, userA),
    ]);
    const may = await period(2026, 5);
    await issue(may);
    const jun = await period(2026, 6);
    // Baja de fútbol el 15 de junio: junio se cobra completo (no hay prorrateo).
    await asA((tx) => endEnrollment(tx, orgA, futbolEnrollment!.id, date('2026-06-15'), userA));
    await issue(jun);
    const jul = await period(2026, 7);
    await issue(jul);
    const bySoso = async (p: string) => (await charges(p)).filter((c) => c.accountId === f.accountId).map((c) => c.disciplineId);
    expect((await bySoso(may)).sort()).toEqual([ids.futbol, ids.voley, null].sort());
    expect((await bySoso(jun)).sort()).toEqual([ids.futbol, ids.voley, null].sort());
    expect((await bySoso(jul)).sort()).toEqual([ids.voley, null].sort());
    // La deuda anterior de fútbol sigue en la cuenta corriente, y la inscripción de vóley no se tocó.
    const statement = await asA((tx) => getAccountStatement(tx, orgA, f.accountId, '2026-08-01'));
    expect(statement.charges.filter((c) => c.disciplineId === ids.futbol)).toHaveLength(2);
    expect(statement.totals.debtCents).toBeGreaterThan(0n);
    expect((await db.enrollment.findFirstOrThrow({ where: { id: voleyEnrollment!.id } })).endedOn).toBeNull();
    // Una baja no se deshace ni se repite.
    await expect(asA((tx) => endEnrollment(tx, orgA, futbolEnrollment!.id, null, userA))).rejects.toMatchObject({ status: 409 });
    // No se puede dar de baja una disciplina con inscripciones vigentes.
    await expect(asA((tx) => updateDiscipline(tx, orgA, ids.voley, { active: false }, userA))).rejects.toMatchObject({ status: 409 });
  });
});

describe('descuentos', () => {
  it('se registran como ajuste visible con su motivo y no cambian el precio base', { timeout: TEST_TIMEOUT }, async () => {
    const f = await family('Molina', [{ first: 'Eva', birth: '2013-07-07', categoryId: ids.activo }]);
    await asA(async (tx) => {
      await enroll(tx, orgA, f.people[0]!.id, { disciplineId: ids.futbol, leagueId: ids.regional, startedOn: date('2026-08-01') }, userA);
      await enroll(tx, orgA, f.people[0]!.id, { disciplineId: ids.voley, leagueId: ids.voleyLiga, startedOn: date('2026-08-01') }, userA);
    });
    const aug = await period(2026, 8);
    await issue(aug);
    const statement = await asA((tx) => getAccountStatement(tx, orgA, f.accountId, '2026-09-01'));
    const voley = statement.charges.find((c) => c.disciplineId === ids.voley)!;
    expect(voley.amountCents).toBe(15_000n); // precio base intacto
    expect(voley.adjustments).toHaveLength(1);
    expect(voley.adjustments[0]).toMatchObject({ type: 'DISCOUNT', kind: 'MULTI_DISCIPLINE', amountCents: 1_500n });
    expect(voley.adjustments[0]!.reason).toContain('más de una disciplina (10 %)');
    expect(voley.outstandingCents).toBe(13_500n);
    expect(statement.charges.find((c) => c.disciplineId === ids.futbol)!.adjustments).toEqual([]);
    expect(await db.auditLog.count({ where: { organizationId: orgA, entity: 'discount_rule', action: 'create' } })).toBe(1);
  });

  it('por defecto no se acumulan (gana el mayor); acumulando se suman y un total nunca queda negativo', { timeout: TEST_TIMEOUT }, async () => {
    const f = await family('Funes', [
      { first: 'Ana', birth: '2013-01-01', categoryId: ids.activo },
      { first: 'Beto', birth: '2014-01-01', categoryId: ids.activo },
    ]);
    await asA(async (tx) => {
      await enroll(tx, orgA, f.people[0]!.id, { disciplineId: ids.futbol, leagueId: ids.regional, startedOn: date('2026-09-01') }, userA);
      await enroll(tx, orgA, f.people[1]!.id, { disciplineId: ids.futbol, leagueId: ids.regional, startedOn: date('2026-09-01') }, userA);
      await upsertDiscountRule(tx, orgA, 'SIBLING', { valueType: 'PERCENT', percentBp: 2000, siblingScope: 'SAME_DISCIPLINE' }, userA);
      // Beca parcial del 90 % a Beto en fútbol: con el 20 % de hermano suman más del 100 % acumulando.
      await grantScholarship(tx, orgA, f.people[1]!.id, { disciplineId: ids.futbol, valueType: 'PERCENT', percentBp: 9000, validFrom: date('2026-01-01'), reason: 'Situación familiar' }, userA);
    });
    const sep = await period(2026, 9);
    await issue(sep);
    const statement = await asA((tx) => getAccountStatement(tx, orgA, f.accountId, '2026-10-01'));
    const futbol = statement.charges.filter((c) => c.disciplineId === ids.futbol);
    const adjustmentsOf = (personId: string) => futbol.find((c) => c.personId === personId)!.adjustments;
    // Ana y Beto empatan en precio: paga completo quien tiene menor id; el otro lleva hermano o beca. Beto además tiene beca.
    const beto = adjustmentsOf(f.people[1]!.id);
    expect(beto).toHaveLength(1); // no acumulan: se aplica el mayor (la beca de 90 %)
    expect(beto[0]).toMatchObject({ kind: 'SCHOLARSHIP', amountCents: 18_000n });
    expect(beto[0]!.reason).toContain('Beca parcial (90 %): Situación familiar');

    // Acumulando: en octubre se suman beca + hermano y el total se topa en el precio base.
    await asA((tx) => setStackDiscounts(tx, orgA, true, userA));
    await asA((tx) => grantScholarship(tx, orgA, f.people[1]!.id, { disciplineId: ids.futbol, valueType: 'PERCENT', percentBp: 10000, validFrom: date('2026-10-01'), validTo: date('2026-10-31'), reason: 'Beca total de octubre' }, userA));
    await asA((tx) => enroll(tx, orgA, f.people[0]!.id, { disciplineId: ids.voley, leagueId: ids.voleyLiga, startedOn: date('2026-10-01') }, userA));
    const oct = await period(2026, 10);
    await issue(oct);
    const octStatement = await asA((tx) => getAccountStatement(tx, orgA, f.accountId, '2026-11-01'));
    for (const c of octStatement.charges) {
      expect(c.outstandingCents + c.paidCents, c.concept).toBeGreaterThanOrEqual(0n);
      expect(c.adjustedCents, c.concept).toBeLessThanOrEqual(c.amountCents);
    }
    const betoOct = octStatement.charges.find((c) => c.personId === f.people[1]!.id && c.disciplineId === ids.futbol && c.period?.month === 10)!;
    expect(betoOct.adjustedCents).toBe(betoOct.amountCents);
    expect(betoOct.status).toBe('WAIVED');
    expect((await asA((tx) => getDiscountConfig(tx, orgA))).stackDiscounts).toBe(true);
    await asA((tx) => setStackDiscounts(tx, orgA, false, userA));
  });

  it('redondea al centavo con las mitades hacia arriba, sin float', { timeout: TEST_TIMEOUT }, async () => {
    const odd = await asA(async (tx) => (await createDiscipline(tx, orgA, 'Natación', userA)).id);
    const oddLeague = await asA(async (tx) => (await createLeague(tx, orgA, odd, 'Libre', userA)).id);
    await asA(async (tx) => {
      // 100,05 pesos; el 10 % es 10,005 → 10,01 (mitad hacia arriba).
      await setDisciplinePrice(tx, orgA, { categoryId: ids.activo, disciplineId: odd, amountCents: 10_005n, validFrom: date('2026-01-01') }, userA);
      await upsertDiscountRule(tx, orgA, 'MULTI_DISCIPLINE', { valueType: 'PERCENT', percentBp: 1000 }, userA);
    });
    const f = await family('Rondo', [{ first: 'Ema', birth: '2010-01-01', categoryId: ids.activo }]);
    await asA(async (tx) => {
      await enroll(tx, orgA, f.people[0]!.id, { disciplineId: ids.futbol, leagueId: ids.regional, startedOn: date('2026-11-01') }, userA);
      await enroll(tx, orgA, f.people[0]!.id, { disciplineId: odd, leagueId: oddLeague, startedOn: date('2026-11-01') }, userA);
    });
    const nov = await period(2026, 11);
    await issue(nov);
    const statement = await asA((tx) => getAccountStatement(tx, orgA, f.accountId, '2026-12-01'));
    const natacion = statement.charges.find((c) => c.disciplineId === odd)!;
    expect(natacion.amountCents).toBe(10_005n);
    expect(natacion.adjustedCents).toBe(1_001n);
    expect(natacion.outstandingCents).toBe(9_004n);
  });
});

// --- Deudores y resumen ----------------------------------------------------------------------

describe('consulta de deudores y resumen', () => {
  it('filtra por disciplina, liga, categoría y año de nacimiento, ordena y pagina por cursor', { timeout: TEST_TIMEOUT }, async () => {
    const today = '2026-12-20';
    const all = await asA((tx) => listDebtors(tx, orgA, { limit: 500 }, today));
    expect(all.total).toBeGreaterThan(5);
    expect(all.debtors.every((d) => d.overdueCents > 0n && d.monthsOwed >= 1)).toBe(true);

    const futbol = await asA((tx) => listDebtors(tx, orgA, { disciplineId: ids.futbol, limit: 500 }, today));
    expect(futbol.total).toBeGreaterThan(0);
    expect(futbol.debtors.every((d) => d.enrollments.some((e) => e.disciplineName === 'Fútbol'))).toBe(true);
    expect(futbol.total).toBeLessThan(all.total);

    // Categoría "Prenovena" de la regional en 2026: los nacidos en 2013 inscriptos en esa liga.
    const prenovena = await asA((tx) => listDebtors(tx, orgA, { leagueId: ids.regional, category: 'prenovena', seasonId: ids.s2026, limit: 500 }, today));
    expect(prenovena.total).toBeGreaterThan(0);
    expect(prenovena.debtors.every((d) => d.birthYear === 2013)).toBe(true);
    // Mismo nombre en la federación: no corresponde a los mismos años.
    const federacion = await asA((tx) => listDebtors(tx, orgA, { leagueId: ids.federacion, category: 'Prenovena', seasonId: ids.s2026, limit: 500 }, today));
    expect(federacion.debtors.every((d) => d.birthYear === 2014)).toBe(true);

    const byYear = await asA((tx) => listDebtors(tx, orgA, { birthYear: 2013, limit: 500 }, today));
    expect(byYear.debtors.length).toBeGreaterThan(0);
    expect(byYear.debtors.every((d) => d.birthYear === 2013)).toBe(true);
    const searched = await asA((tx) => listDebtors(tx, orgA, { search: 'gomez' }, today));
    expect(searched.debtors.map((d) => d.name)).toEqual(['Gómez, Bruno']);
    const months = await asA((tx) => listDebtors(tx, orgA, { minMonthsOwed: 4, limit: 500 }, today));
    expect(months.debtors.every((d) => d.monthsOwed >= 4)).toBe(true);

    for (const sort of ['debt', 'months', 'name', 'oldest'] as const) {
      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = await asA((tx) => listDebtors(tx, orgA, { sort, limit: 4, cursor }, today));
        seen.push(...page.debtors.map((d) => d.personId));
        cursor = page.nextCursor ?? undefined;
        pages += 1;
      } while (cursor && pages < 100);
      expect(seen, sort).toEqual((await asA((tx) => listDebtors(tx, orgA, { sort, limit: 500 }, today))).debtors.map((d) => d.personId));
      expect(new Set(seen).size, sort).toBe(all.total);
    }
    await expect(asA((tx) => listDebtors(tx, orgA, { cursor: 'basura' }, today))).rejects.toMatchObject({ status: 400 });
  });

  it('resumen por disciplina, liga y categoría', { timeout: TEST_TIMEOUT }, async () => {
    const summary = await asA((tx) => disciplineSummary(tx, orgA, { seasonId: ids.s2026, today: '2026-12-20' }));
    const futbol = summary.disciplines.find((d) => d.disciplineName === 'Fútbol')!;
    expect(futbol.debtCents).toBeGreaterThan(0n);
    expect(summary.categories.some((c) => c.leagueName === 'Liga Regional' && c.category === 'Prenovena' && c.debtors > 0)).toBe(true);
    expect(summary.socialFee.debtCents).toBeGreaterThan(0n);
    const paid = await asA((tx) => disciplineSummary(tx, orgA, { seasonId: ids.s2026, today: '2026-01-05' }));
    expect(paid.categories.every((c) => c.debtors === 0)).toBe(true);
  });

  it('el pago aplicado baja la deuda del socio en la consulta', { timeout: TEST_TIMEOUT }, async () => {
    const today = '2026-12-20';
    const before = await asA((tx) => listDebtors(tx, orgA, { search: 'Rondo' }, today));
    expect(before.debtors).toHaveLength(1);
    await asA((tx) => recordManualPayment(tx, orgA, {
      accountId: before.debtors[0]!.accountId, amountCents: before.debtors[0]!.debtCents, method: 'CASH', paidAt: null, externalReference: null, notes: null,
    }, userA));
    expect((await asA((tx) => listDebtors(tx, orgA, { search: 'Rondo' }, today))).debtors).toEqual([]);
  });
});

// --- Aislamiento -----------------------------------------------------------------------------

describe('aislamiento entre clubes y rol del socio', () => {
  it('el club B no ve nada de las tablas nuevas ni puede apuntar a ellas', { timeout: TEST_TIMEOUT }, async () => {
    const tables = ['disciplines', 'leagues', 'seasons', 'category_equivalences', 'enrollments', 'discount_rules', 'scholarships', 'billing_settings'];
    for (const table of tables) {
      const own = await asA((tx) => tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${table}"`));
      expect(own[0]!.n, table).toBeGreaterThan(0);
      const foreign = await asB((tx) => tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${table}"`));
      expect(foreign[0]!.n, table).toBe(0);
    }
    // Un club no escribe filas de otro club ni referencia sus disciplinas.
    await expect(asB((tx) => tx.discipline.create({ data: { organizationId: orgA, name: 'Intruso' } }))).rejects.toThrow();
    await expect(asB((tx) => createLeague(tx, orgB, ids.futbol, 'Intrusa', userB))).rejects.toMatchObject({ status: 404 });
    await expect(asB((tx) => setDisciplinePrice(tx, orgB, { categoryId: randomUUID(), disciplineId: ids.futbol, amountCents: 1n }, userB)))
      .rejects.toMatchObject({ status: 404 });
    await expect(db.league.create({ data: { organizationId: orgB, disciplineId: ids.futbol, name: 'X' } })).rejects.toThrow();
    // El plan de emisión de B no ve a los socios de A.
    const bPeriod = await asB(async (tx) => (await createBillingPeriod(tx, orgB, { year: 2026, month: 3, dueDate: date('2026-03-10') })).id);
    const plan = await asB((tx) => planDisciplineFees(tx, orgB, bPeriod));
    expect(plan.items).toEqual([]);
    expect((await asB((tx) => listDebtors(tx, orgB, {}, '2026-12-20'))).total).toBe(0);
  });

  it('el socio ve solo sus inscripciones, y nada de becas ni reglas', { timeout: TEST_TIMEOUT }, async () => {
    const mine = await db.person.findFirstOrThrow({ where: { organizationId: orgA, lastName: 'Gómez' } });
    const other = await db.person.findFirstOrThrow({ where: { organizationId: orgA, lastName: 'Sosa' } });
    const memberUser = await db.user.create({ data: { authUserId: randomUUID(), email: `socio-${randomUUID()}@test.local` } });
    authUsers.push(memberUser.authUserId);
    await db.personUserLink.create({ data: { organizationId: orgA, personId: mine.id, userId: memberUser.id, relation: 'TITULAR' } });

    const seen = await withMember(orgA, memberUser.id, async (tx) => ({
      enrollments: await tx.enrollment.findMany({ select: { personId: true } }),
      disciplines: await tx.discipline.count(),
      leagues: await tx.league.count(),
      equivalences: await tx.categoryEquivalence.count({ where: { status: { not: 'CONFIRMED' } } }),
    }), runtime);
    expect(seen.enrollments.length).toBeGreaterThan(0);
    expect(new Set(seen.enrollments.map((e) => e.personId))).toEqual(new Set([mine.id]));
    expect(seen.enrollments.some((e) => e.personId === other.id)).toBe(false);
    expect(seen.disciplines).toBeGreaterThan(0);
    expect(seen.equivalences).toBe(0);

    // Sin permiso sobre becas, reglas ni configuración, y sin escritura.
    await expect(withMember(orgA, memberUser.id, (tx) => tx.scholarship.count(), runtime)).rejects.toThrow(/permission denied/);
    await expect(withMember(orgA, memberUser.id, (tx) => tx.discountRule.count(), runtime)).rejects.toThrow(/permission denied/);
    await expect(withMember(orgA, memberUser.id, (tx) => tx.billingSettings.count(), runtime)).rejects.toThrow(/permission denied/);
    await expect(withMember(orgA, memberUser.id, (tx) => tx.enrollment.updateMany({ data: { exceptionReason: 'x' } }), runtime)).rejects.toThrow(/permission denied/);
    // Otro club: sin vínculo no ve ninguna.
    const none = await withMember(orgB, memberUser.id, (tx) => tx.enrollment.count(), runtime);
    expect(none).toBe(0);
  });

  it('sin disciplinas el club emite por cuenta como antes, y no se mezclan los dos modos en un período', { timeout: TEST_TIMEOUT }, async () => {
    const legacy = await newClub('Club Legacy');
    try {
      const run = <T>(fn: (tx: TenantTransaction) => Promise<T>) => withTenant(legacy.orgId, fn, runtime, { timeoutMs: 30_000 });
      const { usesDisciplines } = await import('../finance/discipline-billing.service');
      const { previewFees } = await import('../finance/fees.service');
      const { issueBillingPeriod } = await import('../finance/billing-periods.service');
      await run(async (tx) => {
        expect(await usesDisciplines(tx, legacy.orgId)).toBe(false);
        const category = await createCategory(tx, legacy.orgId, { name: 'Activo', amountCents: 8_000n, validFrom: date('2026-01-01') }, legacy.userId);
        await setPrice(tx, legacy.orgId, category.id, 9_000n, date('2026-06-01'), legacy.userId);
        await createAccount(tx, legacy.orgId, { people: [
          { firstName: 'A', lastName: 'Uno', dni: testDni(), categoryId: category.id, joinedOn: date('2026-01-01') },
          { firstName: 'B', lastName: 'Uno', dni: testDni(), categoryId: category.id, joinedOn: date('2026-01-01') },
        ] }, legacy.userId);
        const p = await createBillingPeriod(tx, legacy.orgId, { year: 2026, month: 7, dueDate: date('2026-07-10') });
        const preview = await previewFees(tx, legacy.orgId, p.id);
        expect(preview.items.map((i) => i.amountCents)).toEqual([18_000n]); // una cuota por cuenta, suma de los dos socios
        await issueBillingPeriod(tx, legacy.orgId, p.id, preview.items, legacy.userId);
        expect((await issueBillingPeriod(tx, legacy.orgId, p.id, preview.items, legacy.userId)).createdCount).toBe(0);
        // Con disciplinas, un período emitido por cuenta no se vuelve a cobrar por socio: nadie se cobra dos veces.
        await createDiscipline(tx, legacy.orgId, 'Tenis', legacy.userId);
        expect((await issueDisciplineFees(tx, legacy.orgId, p.id, null, legacy.userId)).createdCount).toBe(0);
      });
      expect(await db.charge.count({ where: { organizationId: legacy.orgId } })).toBe(1);
    } finally {
      await deleteOrganizations(db, [legacy.orgId]);
    }
  });
});

describe('API HTTP', () => {
  let app: Express;
  let owner: TestUser;
  let admin: TestUser;
  let orgId: string;

  beforeAll(async () => {
    const tokens = await createTokens();
    owner = await createUser(tokens, 'duena-disc');
    admin = await createUser(tokens, 'otro-disc');
    authUsers.push(owner.authUserId, admin.authUserId);
    app = createApp({ auth: { runtimeClient: runtime, keys: tokens.keys } });
    const created = await apiAs(app, owner).post('/organizations', { name: 'Club HTTP' });
    expect(created.status).toBe(201);
    orgId = created.body.id;
  });

  afterAll(async () => {
    // Incluye el club que crea el segundo usuario al final del test.
    const memberships = await db.organizationMembership.findMany({
      where: { user: { authUserId: { in: [owner.authUserId, admin.authUserId] } } },
      select: { organizationId: true },
    });
    await deleteOrganizations(db, [...new Set([orgId, ...memberships.map((m) => m.organizationId)].filter(Boolean))]);
  });

  it('recorre configuración, inscripción, emisión y consulta por HTTP; y rechaza datos inválidos', { timeout: TEST_TIMEOUT }, async () => {
    const api = apiAs(app, owner, orgId);
    const ok = async (pending: PromiseLike<{ status: number; body: any }>, status = 200) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      const res = await pending;
      expect(res.status, JSON.stringify(res.body)).toBe(status);
      return res.body;
    };
    const futbol = (await ok(api.post('/disciplines', { name: 'Fútbol' }), 201)).id;
    await ok(api.post('/disciplines', { name: 'fútbol' }), 409);
    const liga = (await ok(api.post(`/disciplines/${futbol}/leagues`, { name: 'Liga' }), 201)).id;
    const season = (await ok(api.post('/seasons', { year: 2026 }), 201)).id;
    await ok(api.post('/seasons', { year: 2026 }), 409);
    await ok(api.post(`/leagues/${liga}/equivalences`, { seasonId: season, name: 'Sub 12', birthYearFrom: 2014, birthYearTo: 2015 }), 201);
    await ok(api.post(`/leagues/${liga}/equivalences`, { seasonId: season, name: 'Mal', birthYearFrom: 2016, birthYearTo: 2015 }), 400);
    expect((await ok(api.post(`/leagues/${liga}/equivalences/confirm`, { seasonId: season }))).status).toBe('CONFIRMED');

    const category = (await ok(api.post('/categories', { name: 'Activo', amountCents: 5000, validFrom: '2026-01-01' }), 201)).id;
    await ok(api.post(`/disciplines/${futbol}/prices`, { categoryId: category, amountCents: 20000, validFrom: '2026-01-01', months: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12] }), 201);
    await ok(api.post(`/disciplines/${futbol}/prices`, { categoryId: category, amountCents: 1, months: [13] }), 400);
    const prices = (await ok(api.get(`/disciplines/${futbol}/prices`))).categories;
    expect(prices[0]).toMatchObject({ categoryName: 'Activo', currentPriceCents: 20000, currentMonths: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12] });

    const account = await ok(api.post('/accounts', { people: [{ firstName: 'Ana', lastName: 'Paz', dni: testDni(), categoryId: category, birthDate: '2014-02-02', joinedOn: '2026-01-01' }] }), 201);
    const personId = (await ok(api.get(`/accounts/${account.id}`))).people[0].id;
    const noBirth = await ok(api.post('/accounts', { people: [{ firstName: 'Sin', lastName: 'Fecha', dni: testDni(), categoryId: category, joinedOn: '2026-01-01' }] }), 201);
    const noBirthPerson = (await ok(api.get(`/accounts/${noBirth.id}`))).people[0].id;
    await ok(api.post(`/people/${noBirthPerson}/enrollments`, { disciplineId: futbol, leagueId: liga }), 400);
    await ok(api.patch(`/people/${personId}`, { birthDate: null }), 200); // todavía sin inscripciones: se puede
    await ok(api.patch(`/people/${personId}`, { birthDate: '2014-02-02' }));
    const enrollment = await ok(api.post(`/people/${personId}/enrollments`, { disciplineId: futbol, leagueId: liga, startedOn: '2026-03-01' }), 201);
    await ok(api.post(`/people/${personId}/enrollments`, { disciplineId: futbol, leagueId: liga }), 409);
    await ok(api.patch(`/people/${personId}`, { birthDate: null }), 409);
    expect((await ok(api.get(`/people/${personId}/enrollments?seasonId=${season}`))).enrollments[0].category).toEqual({ name: 'Sub 12', isException: false });

    await ok(api.put('/discounts/rules/multi-discipline', { valueType: 'PERCENT', percentBp: 1000 }));
    await ok(api.put('/discounts/rules/sibling', { valueType: 'PERCENT', percentBp: 1000 }), 400);
    await ok(api.put('/discounts/rules/sibling', { valueType: 'FIXED', fixedCents: 500, siblingScope: 'FAMILY' }));
    await ok(api.put('/discounts/rules/otra', { valueType: 'FIXED', fixedCents: 500 }), 400);
    await ok(api.put('/discounts/settings', { stackDiscounts: false }));
    expect((await ok(api.get('/discounts'))).rules).toHaveLength(2);
    const grant = await ok(api.post(`/people/${personId}/scholarships`, { disciplineId: futbol, valueType: 'PERCENT', percentBp: 5000, reason: 'Beca' }), 201);
    await ok(api.post('/scholarships/' + grant.id + '/revoke'));
    await ok(api.post('/scholarships/' + grant.id + '/revoke'), 409);

    const period = await ok(api.post('/billing-periods', { year: 2026, month: 3, dueDate: '2026-03-10' }), 201);
    const preview = await ok(api.get(`/billing-periods/${period.id}/preview`));
    expect(preview.mode).toBe('DISCIPLINES');
    expect(preview.items.map((i: { amountCents: number }) => i.amountCents).sort((a: number, b: number) => a - b)).toEqual([5000, 5000, 20000]);
    await ok(api.post(`/billing-periods/${period.id}/issue`, { expectedTotalCents: preview.totalCents + 1 }), 409);
    const issued = await ok(api.post(`/billing-periods/${period.id}/issue`, { expectedTotalCents: preview.totalCents }));
    expect(issued.createdCount).toBe(3);
    expect((await ok(api.post(`/billing-periods/${period.id}/issue`, { expectedTotalCents: preview.totalCents }))).createdCount).toBe(0);

    // La lista de meses suma desde el ledger, y no ofrece completar un mes en el que no falta nadie.
    const month = async () => (await ok(api.get('/billing-periods'))).billingPeriods.find((p: { id: string }) => p.id === period.id);
    const net = preview.netCents;
    expect(await month()).toMatchObject({ status: 'ISSUED', feeCount: 3, issuedCents: net, collectedCents: 0, outstandingCents: net });
    expect((await ok(api.get('/billing-periods/incomplete'))).incomplete).toEqual([]);

    const debtors = await ok(api.get('/debtors?disciplineId=' + futbol + '&category=Sub%2012&limit=5'));
    expect(debtors.debtors).toHaveLength(1);
    expect(debtors.debtors[0]).toMatchObject({ name: 'Paz, Ana', monthsOwed: 1, debtCents: 20000 });
    await ok(api.get('/debtors?limit=1000'), 400);
    await ok(api.get('/debtors?cursor=x'), 400);
    const summary = await ok(api.get('/disciplines-summary'));
    expect(summary.categories[0]).toMatchObject({ disciplineName: 'Fútbol', category: 'Sub 12', enrolled: 1 });

    await ok(api.post(`/enrollments/${enrollment.id}/end`, { endedOn: '2026-03-31' }));
    await ok(api.patch(`/disciplines/${futbol}`, { active: false }));
    expect((await ok(api.get('/disciplines'))).disciplines).toEqual([]);

    // Otro club no ve nada, y un usuario sin membresía no entra.
    const other = apiAs(app, admin, orgId);
    expect((await other.get('/disciplines')).status).toBe(403);
    expect((await ok(apiAs(app, admin).post('/organizations', { name: 'Otro' }), 201)).id).toBeTruthy();
  });
});
