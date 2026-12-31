import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { withMember } from '../../infrastructure/database/member';
import { createPrismaClient } from '../../infrastructure/database/prismaClient';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { parseDateOnly } from '../../shared/utils/dates';
import { adminClient, apiAs, createTokens, createUser, deleteOrganizations, runtimeClient, type TestUser, testDni } from '../../testing/helpers';
import { recordManualPayment, reverseManualPayment } from '../payments/payments.service';
import type { Permission } from '../memberships/permissions';
import { createAccount, createCategory } from '../people/people.service';
import { endEnrollment, enroll } from '../sports/enrollments.service';
import { addEquivalence, confirmEquivalences, createDiscipline, createLeague, createSeason } from '../sports/sports.service';
import { createBillingPeriod, periodTotals } from './billing-periods.service';
import { getAccountCollection, recordNotice, recordPromise } from './collection.service';
import { issueDisciplineFees } from './discipline-billing.service';
import { listDebtorFamilies } from './families.service';
import { adjustCharge, createCharge } from './fees.service';
import { getClubHome } from './home.service';
import { getAccountStatement } from './ledger.service';
import { getAccountLibreta, getPersonLibreta } from './libreta.service';
import { grantScholarship, setDisciplinePrice, upsertDiscountRule } from './pricing.service';

/**
 * Libreta anual, deudores por familia, avisos y promesas, e inicio del club, contra Postgres real. Cada `describe`
 * arma su propio club para no depender del orden.
 */
const db = adminClient();
const runtime = runtimeClient();
const date = (value: string) => parseDateOnly(value, 'fecha');
const T = { timeout: 120_000 };
const orgs: string[] = [];
const authUsers: string[] = [];
const TODAY = '2026-06-20';

async function club(name: string) {
  const org = await db.organization.create({ data: { name, slug: `${name}-${randomUUID().slice(0, 8)}`.toLowerCase().replace(/\s+/g, '-') } });
  const authUserId = randomUUID();
  authUsers.push(authUserId);
  const user = await db.user.create({ data: { authUserId, email: `${authUserId}@test.local` } });
  await db.organizationMembership.create({ data: { organizationId: org.id, userId: user.id, role: 'OWNER' } });
  orgs.push(org.id);
  const as = <R>(fn: (tx: TenantTransaction) => Promise<R>) => withTenant(org.id, fn, runtime, { timeoutMs: 60_000 });
  return { orgId: org.id, userId: user.id, authUserId, as };
}
type Club = Awaited<ReturnType<typeof club>>;

/** Fútbol y vóley, una liga cada una, tabla 2026 confirmada, precio social 1.000 y fútbol 20.000, vóley 15.000. */
async function world(c: Club) {
  return c.as(async (tx) => {
    const futbol = (await createDiscipline(tx, c.orgId, 'Fútbol', c.userId)).id;
    const voley = (await createDiscipline(tx, c.orgId, 'Vóley', c.userId)).id;
    const liga = (await createLeague(tx, c.orgId, futbol, 'Liga', c.userId)).id;
    const ligaV = (await createLeague(tx, c.orgId, voley, 'Liga V', c.userId)).id;
    const season = (await createSeason(tx, c.orgId, { year: 2026 }, c.userId)).id;
    await addEquivalence(tx, c.orgId, liga, season, { name: 'Novena', birthYearFrom: 2014, birthYearTo: 2015 }, c.userId);
    await addEquivalence(tx, c.orgId, ligaV, season, { name: 'Sub 12', birthYearFrom: 2014, birthYearTo: 2015 }, c.userId);
    await confirmEquivalences(tx, c.orgId, liga, season, c.userId);
    await confirmEquivalences(tx, c.orgId, ligaV, season, c.userId);
    const cat = (await createCategory(tx, c.orgId, { name: 'Activo', amountCents: 1_000n, validFrom: date('2026-01-01') }, c.userId)).id;
    await setDisciplinePrice(tx, c.orgId, { categoryId: cat, disciplineId: futbol, amountCents: 20_000n, validFrom: date('2026-01-01') }, c.userId);
    await setDisciplinePrice(tx, c.orgId, { categoryId: cat, disciplineId: voley, amountCents: 15_000n, validFrom: date('2026-01-01') }, c.userId);
    return { futbol, voley, liga, ligaV, season, cat };
  });
}
type World = Awaited<ReturnType<typeof world>>;

/** Una cuenta con un integrante por cada `kids`. */
async function fam(c: Club, w: World, label: string, kids: { first: string; birth: string }[], phone: string | null = '221 555-0001') {
  return c.as(async (tx) => {
    const account = await createAccount(tx, c.orgId, {
      name: `Familia ${label}`, phone,
      people: kids.map((k) => ({ firstName: k.first, lastName: label, dni: testDni(), categoryId: w.cat, birthDate: date(k.birth), joinedOn: date('2025-01-01') })),
    }, c.userId);
    return { accountId: account.id, people: await tx.person.findMany({ where: { accountId: account.id }, orderBy: { firstName: 'asc' } }) };
  });
}

const period = (c: Club, month: number) =>
  c.as(async (tx) => (await createBillingPeriod(tx, c.orgId, { year: 2026, month, dueDate: date(`2026-${String(month).padStart(2, '0')}-10`) })).id);
const issue = (c: Club, periodId: string) => c.as((tx) => issueDisciplineFees(tx, c.orgId, periodId, null, c.userId));
const pay = (c: Club, accountId: string, amountCents: bigint, paidAt: string | null) =>
  c.as((tx) => recordManualPayment(tx, c.orgId, {
    accountId, amountCents, method: 'CASH', paidAt: paidAt ? new Date(paidAt) : null, externalReference: null, notes: null,
  }, c.userId, { acceptExcess: true }));
const enrollIn = (c: Club, personId: string, disciplineId: string, leagueId: string, startedOn: string) =>
  c.as((tx) => enroll(tx, c.orgId, personId, { disciplineId, leagueId, startedOn: date(startedOn) }, c.userId));

afterAll(async () => {
  await deleteOrganizations(db, orgs);
  await db.user.deleteMany({ where: { authUserId: { in: authUsers } } });
  await Promise.all([db.$disconnect(), runtime.$disconnect()]);
});

const line = (libreta: Awaited<ReturnType<typeof getPersonLibreta>>, name: string, person = 0) =>
  libreta.people[person]!.lines.find((l) => l.name === name)!;

describe('libreta: cada estado, pagos que cruzan meses, reversión y día de pago en Argentina', () => {
  let c: Club;
  let w: World;
  beforeAll(async () => {
    c = await club('Libreta Estados');
    w = await world(c);
    for (let m = 1; m <= 6; m += 1) await period(c, m);
  }, 120_000);

  it('un pago que cruza varios meses, con el día de pago en hora de Argentina y el orden fijo del reparto', T, async () => {
    const ana = await fam(c, w, 'Cruce', [{ first: 'Ana', birth: '2014-06-01' }]);
    await enrollIn(c, ana.people[0]!.id, w.futbol, w.liga, '2026-01-01');
    const periods = await c.as((tx) => tx.billingPeriod.findMany({ where: { organizationId: c.orgId }, orderBy: { month: 'asc' } }));
    for (const p of periods) await issue(c, p.id);
    // 2026-03-11 01:30 UTC = 10 de marzo, 22:30 en Argentina: el día de pago es el 10, no el 11.
    await pay(c, ana.accountId, 52_500n, '2026-03-11T01:30:00.000Z');
    const libreta = await c.as((tx) => getPersonLibreta(tx, c.orgId, ana.people[0]!.id, { year: 2026, today: TODAY }));
    const fut = line(libreta, 'Fútbol');
    const social = line(libreta, 'Cuota social');
    // Enero y febrero: pagos completos (21.000 cada mes), terminados de pagar el mismo día.
    for (const m of [0, 1]) {
      expect(fut.months[m]).toMatchObject({ state: 'PAID', paidOn: '2026-03-10', remainingCents: 0n });
      expect(social.months[m]).toMatchObject({ state: 'PAID', paidOn: '2026-03-10' });
    }
    // Marzo: queda 10.500. El reparto es fijo: primero la cuota social (1.000), después Fútbol (9.500 de 20.000).
    expect(social.months[2]).toMatchObject({ state: 'PAID', paidOn: '2026-03-10' });
    expect(fut.months[2]).toMatchObject({ state: 'PARTIAL', paidCents: 9_500n, remainingCents: 10_500n, paidOn: null, overdue: true });
    // Abril a junio: adeudado y vencido. Julio en adelante: todavía sin emitir.
    for (const m of [3, 4, 5]) expect(fut.months[m]).toMatchObject({ state: 'DUE', overdue: true, remainingCents: 20_000n });
    expect(fut.months[5]).toMatchObject({ dueDate: '2026-06-10' });
    for (const m of [6, 11]) expect(fut.months[m].state).toBe('NOT_ISSUED');
    expect(libreta.people[0]!.tira).toBe('PPADDDFFFFFF');
    expect(fut.totals).toMatchObject({ debtCents: 10_500n + 60_000n, paidCents: 49_500n + 0n + 0n });
  });

  it('una cuota de la cuenta entera, sin socio, aparece en su propia fila y en la miniatura', T, async () => {
    const sola = await fam(c, w, 'Entera', [{ first: 'Ema', birth: '2014-06-01' }]);
    expect((await c.as((tx) => getAccountLibreta(tx, c.orgId, sola.accountId, { year: 2026, today: TODAY }))).accountLine).toBeNull();
    const period = await db.billingPeriod.findFirstOrThrow({ where: { organizationId: c.orgId, year: 2026, month: 5 } });
    await db.charge.create({
      data: {
        organizationId: c.orgId, accountId: sola.accountId, billingPeriodId: period.id, type: 'FEE', concept: 'Cuota Mayo',
        amountCents: 7_000n, dueDate: date('2026-05-10'), createdByUserId: c.userId,
      },
    });
    const libreta = await c.as((tx) => getAccountLibreta(tx, c.orgId, sola.accountId, { year: 2026, today: TODAY }));
    expect(libreta.accountLine!.months[4]).toMatchObject({ state: 'DUE', remainingCents: 7_000n, overdue: true });
    expect(libreta.totals.debtCents).toBe(7_000n);
    expect(libreta.people[0]!.totals.debtCents).toBe(0n);
    const page = await c.as((tx) => listDebtorFamilies(tx, c.orgId, { search: 'entera' }, { today: TODAY }));
    expect(page).toMatchObject({ total: 1, totalOverdueCents: 7_000n });
    expect(page.families[0]!.accountTira![4]).toBe('D');
  });

  it('el reparto de un pago parcial es siempre el mismo: cuota social, después disciplinas por nombre', T, async () => {
    const octava = await c.as(async (tx) => createLeague(tx, c.orgId, w.futbol, `Liga ${randomUUID().slice(0, 4)}`, c.userId));
    expect(octava.id).toBeTruthy();
    for (let i = 0; i < 4; i += 1) {
      const f = await fam(c, w, `Orden${i}`, [{ first: 'Tomi', birth: '2014-06-01' }]);
      // Se inscribe primero a vóley: el id de la inscripción no tiene que decidir nada.
      await enrollIn(c, f.people[0]!.id, w.voley, w.ligaV, '2026-04-01');
      await enrollIn(c, f.people[0]!.id, w.futbol, w.liga, '2026-04-01');
      const apr = (await c.as((tx) => tx.billingPeriod.findFirstOrThrow({ where: { organizationId: c.orgId, month: 4 } }))).id;
      await issue(c, apr);
      await pay(c, f.accountId, 5_000n, '2026-04-05T15:00:00.000Z');
      const libreta = await c.as((tx) => getPersonLibreta(tx, c.orgId, f.people[0]!.id, { year: 2026, today: TODAY }));
      expect(line(libreta, 'Cuota social').months[3]).toMatchObject({ state: 'PAID', paidCents: 1_000n });
      expect(line(libreta, 'Fútbol').months[3]).toMatchObject({ state: 'PARTIAL', paidCents: 4_000n });
      expect(line(libreta, 'Vóley').months[3]).toMatchObject({ state: 'DUE', paidCents: 0n });
    }
  });

  it('una reversión vuelve a abrir el mes', T, async () => {
    const f = await fam(c, w, 'Reversa', [{ first: 'Lola', birth: '2014-06-01' }]);
    const jan = (await c.as((tx) => tx.billingPeriod.findFirstOrThrow({ where: { organizationId: c.orgId, month: 1 } }))).id;
    await issue(c, jan);
    const { payment } = await pay(c, f.accountId, 1_000n, '2026-01-09T15:00:00.000Z');
    const personId = f.people[0]!.id;
    const read = () => c.as((tx) => getPersonLibreta(tx, c.orgId, personId, { year: 2026, today: TODAY }));
    expect(line(await read(), 'Cuota social').months[0]).toMatchObject({ state: 'PAID', paidOn: '2026-01-09' });
    await c.as((tx) => reverseManualPayment(tx, c.orgId, f.accountId, payment.id, c.userId, 'Se cargó dos veces'));
    expect(line(await read(), 'Cuota social').months[0]).toMatchObject({ state: 'DUE', paidOn: null, remainingCents: 1_000n, overdue: true });
  });

  it('anulado, becado y sin cobro; la familia entera en una consulta', T, async () => {
    const f = await fam(c, w, 'Estados', [
      { first: 'Cora', birth: '2014-06-01' }, { first: 'Dani', birth: '2014-07-01' }, { first: 'Eva', birth: '2015-01-01' },
    ]);
    const [cora, dani, eva] = f.people.map((p) => p.id) as [string, string, string];
    await enrollIn(c, cora, w.futbol, w.liga, '2026-01-01');
    await enrollIn(c, dani, w.futbol, w.liga, '2026-01-01');
    await enrollIn(c, eva, w.futbol, w.liga, '2026-03-01'); // enero y febrero ya se emitieron sin su cuota
    await c.as((tx) => grantScholarship(tx, c.orgId, dani, { disciplineId: w.futbol, valueType: 'PERCENT', percentBp: 10_000, validFrom: date('2026-01-01'), reason: 'Situación familiar delicada' }, c.userId));
    const jan = (await c.as((tx) => tx.billingPeriod.findFirstOrThrow({ where: { organizationId: c.orgId, month: 1 } }))).id;
    const feb = (await c.as((tx) => tx.billingPeriod.findFirstOrThrow({ where: { organizationId: c.orgId, month: 2 } }))).id;
    await issue(c, jan);
    await issue(c, feb);
    const corasJan = await db.charge.findFirstOrThrow({ where: { organizationId: c.orgId, billingPeriodId: jan, personId: cora, disciplineId: w.futbol } });
    await c.as((tx) => adjustCharge(tx, c.orgId, corasJan.id, { type: 'VOID', reason: 'No entrenó' }, c.userId));
    const libreta = await c.as((tx) => getAccountLibreta(tx, c.orgId, f.accountId, { year: 2026, today: TODAY }));
    expect(libreta.people).toHaveLength(3);
    const of = (id: string) => libreta.people.find((p) => p.personId === id)!;
    const l = (id: string, name: string) => of(id).lines.find((x) => x.name === name)!;
    expect(l(cora, 'Fútbol').months[0]).toMatchObject({ state: 'VOIDED', netCents: 0n, remainingCents: 0n });
    expect(l(cora, 'Fútbol').months[1].state).toBe('DUE');
    expect(l(dani, 'Fútbol').months[0]).toMatchObject({ state: 'SCHOLARSHIP', netCents: 0n, adjustedCents: 20_000n });
    expect(l(dani, 'Cuota social').months[0].state).toBe('DUE');
    expect(l(eva, 'Fútbol').months[0].state).toBe('NO_CHARGE');
    expect(l(eva, 'Fútbol').months[1].state).toBe('NO_CHARGE');
    expect(l(eva, 'Fútbol').months[2].state).toBe('NO_CHARGE'); // marzo se emitió antes de que ella entrara
    expect(l(eva, 'Fútbol').months[8].state).toBe('NOT_ISSUED'); // septiembre todavía no existe
    // La libreta no lleva el motivo interno de la beca ni ningún usuario del club.
    expect(JSON.stringify(libreta, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))).not.toContain('Situación familiar');
  });
});

describe('promesas y avisos', () => {
  let c: Club;
  let w: World;
  let acct: { accountId: string; people: { id: string }[] };
  beforeAll(async () => {
    c = await club('Promesas');
    w = await world(c);
    acct = await fam(c, w, 'Promete', [{ first: 'Nico', birth: '2014-06-01' }]);
    const may = await period(c, 5);
    await issue(c, may);
  }, 120_000);
  const status = async (today: string) => {
    const r = await c.as((tx) => getAccountCollection(tx, c.orgId, acct.accountId, today));
    return r.promises[0]?.status;
  };

  it('solo se agregan, con quién y cuándo; reenviar el mismo pedido no duplica', T, async () => {
    const requestId = randomUUID();
    const first = await c.as((tx) => recordNotice(tx, c.orgId, acct.accountId, { channel: 'WHATSAPP', note: 'Se le mandó el total', requestId }, c.userId));
    const again = await c.as((tx) => recordNotice(tx, c.orgId, acct.accountId, { channel: 'WHATSAPP', requestId }, c.userId));
    expect(again.id).toBe(first.id);
    expect(await db.collectionNotice.count({ where: { accountId: acct.accountId } })).toBe(1);
    expect(await db.auditLog.count({ where: { organizationId: c.orgId, entity: 'collection_notice', entityId: first.id, userId: c.userId } })).toBe(1);
    const history = await c.as((tx) => getAccountCollection(tx, c.orgId, acct.accountId, TODAY));
    expect(history.notices[0]).toMatchObject({ channel: 'WHATSAPP', userId: c.userId, note: 'Se le mandó el total' });
    // Ni el club ni el dueño de las tablas pueden modificar o borrar un aviso.
    await expect(db.collectionNotice.update({ where: { id: first.id }, data: { note: 'cambiado' } })).rejects.toThrow(/no se modifican ni se borran/);
    await expect(db.collectionNotice.delete({ where: { id: first.id } })).rejects.toThrow(/no se modifican ni se borran/);
    await expect(c.as((tx) => tx.$executeRaw`UPDATE collection_notices SET note = 'x'`)).rejects.toThrow();
    await expect(c.as((tx) => tx.$executeRaw`DELETE FROM payment_promises`)).rejects.toThrow();
  });

  it('una promesa se cumple con los pagos, vence con la fecha y una reversión la reabre', T, async () => {
    // Vencida el 15 de junio, con 2 de junio como "hoy" al prometer.
    const promise = await c.as((tx) => recordPromise(tx, c.orgId, acct.accountId, { promisedOn: date('2026-06-15') }, c.userId, '2026-06-02'));
    expect(promise.amountCents).toBe(1_000n); // lo vencido: la cuota social de mayo
    expect(await status('2026-06-10')).toBe('PENDING');
    expect(await status('2026-06-15')).toBe('PENDING'); // el día prometido todavía es plazo
    expect(await status('2026-06-16')).toBe('OVERDUE');
    // Un pago de antes de la promesa no la cumple.
    await pay(c, acct.accountId, 1_000n, '2020-01-01T12:00:00.000Z');
    expect(await status('2026-06-16')).toBe('OVERDUE');
    // Tampoco uno hecho el mismo día pero antes de prometer.
    const [{ created_at: promisedAt }] = await db.$queryRaw<[{ created_at: Date }]>`SELECT created_at FROM payment_promises WHERE id = ${promise.id}::uuid`;
    await pay(c, acct.accountId, 1_000n, new Date(promisedAt.getTime() - 3_600_000).toISOString());
    expect(await status('2026-06-16')).toBe('OVERDUE');
    // Un pago por lo prometido, desde que se registró la promesa, la cumple (aunque sea tarde).
    const { payment } = await pay(c, acct.accountId, 1_000n, null);
    expect(await status('2026-06-16')).toBe('FULFILLED');
    await c.as((tx) => reverseManualPayment(tx, c.orgId, acct.accountId, payment.id, c.userId, 'Rebotó'));
    expect(await status('2026-06-16')).toBe('OVERDUE');
  });

  it('el mismo día de la promesa: sin hora cumple; con hora tiene que ser posterior', T, async () => {
    // Promesa anotada el 2 de junio a las 15:00 de Argentina.
    const promised = async (label: string) => {
      const f = await fam(c, w, label, [{ first: 'Uno', birth: '2014-06-01' }]);
      await db.paymentPromise.create({ data: {
        organizationId: c.orgId, accountId: f.accountId, promisedOn: date('2026-06-15'), amountCents: 1_000n,
        createdByUserId: c.userId, createdAt: new Date('2026-06-02T18:00:00.000Z'),
      } });
      return f.accountId;
    };
    const after = async (label: string, paidAt: string) => {
      const accountId = await promised(label);
      await pay(c, accountId, 1_000n, paidAt);
      return (await c.as((tx) => getAccountCollection(tx, c.orgId, accountId, '2026-06-16'))).promises[0]!.status;
    };
    // Solo la fecha (transferencia: 12:00 de Argentina).
    expect(await after('MismoDia', '2026-06-02T15:00:00.000Z')).toBe('FULFILLED');
    expect(await after('Vispera', '2026-06-01T15:00:00.000Z')).toBe('OVERDUE');
    // Con hora: antes de prometer no cuenta, después sí.
    expect(await after('HoraAntes', '2026-06-02T17:00:00.000Z')).toBe('OVERDUE');
    expect(await after('HoraDespues', '2026-06-02T19:00:00.000Z')).toBe('FULFILLED');
  });

  it('una promesa nueva reemplaza a la anterior y no se promete en el pasado ni a más de 90 días', T, async () => {
    const second = await c.as((tx) => recordPromise(tx, c.orgId, acct.accountId, { promisedOn: date('2026-07-05'), amountCents: 500n }, c.userId, '2026-06-20'));
    const history = await c.as((tx) => getAccountCollection(tx, c.orgId, acct.accountId, '2026-06-21'));
    expect(history.promises.map((p) => p.status)).toEqual(['PENDING', 'SUPERSEDED']);
    expect(history.promises[0]!.id).toBe(second.id);
    await expect(c.as((tx) => recordPromise(tx, c.orgId, acct.accountId, { promisedOn: date('2026-06-19'), amountCents: 1n }, c.userId, '2026-06-20')))
      .rejects.toMatchObject({ status: 400 });
    await expect(c.as((tx) => recordPromise(tx, c.orgId, acct.accountId, { promisedOn: date('2026-09-19'), amountCents: 1n }, c.userId, '2026-06-20')))
      .rejects.toMatchObject({ status: 400 });
  });
});

describe('deudores por familia', () => {
  let c: Club;
  let w: World;
  const families: { accountId: string; label: string; personIds: string[] }[] = [];
  beforeAll(async () => {
    c = await club('Familias');
    w = await world(c);
    // Siete familias con exactamente la misma deuda (mismo valor de orden: el cursor tiene que desempatar).
    for (let i = 0; i < 7; i += 1) {
      const label = `Igual${i}`;
      const f = await fam(c, w, label, [{ first: 'Uno', birth: '2014-06-01' }], i === 6 ? null : `221 555-000${i}`);
      families.push({ accountId: f.accountId, label, personIds: f.people.map((p) => p.id) });
    }
    // Una familia que debe más, con dos hermanos; uno sin categoría (nació en 2009, la tabla no lo cubre).
    const big = await fam(c, w, 'Mayor', [{ first: 'Chico', birth: '2014-06-01' }, { first: 'Grande', birth: '2009-06-01' }]);
    families.push({ accountId: big.accountId, label: 'Mayor', personIds: big.people.map((p) => p.id) });
    for (const f of families) for (const personId of f.personIds) await enrollIn(c, personId, w.futbol, w.liga, '2026-01-01');
    for (const m of [3, 4, 5]) await issue(c, await period(c, m));
  }, 180_000);

  it('agrupa por cuenta con el total, los integrantes y la miniatura de meses', T, async () => {
    const page = await c.as((tx) => listDebtorFamilies(tx, c.orgId, { year: 2026 }, { today: TODAY }));
    expect(page.total).toBe(8);
    const mayor = page.families[0]!;
    expect(mayor.name).toBe('Familia Mayor');
    // 3 meses × (social 1.000 + fútbol 20.000) × 2 integrantes.
    expect(mayor).toMatchObject({ overdueCents: 126_000n, debtCents: 126_000n, monthsOwed: 3, phone: '221 555-0001', hasPhone: true });
    expect(mayor.members.map((m) => m.name)).toEqual(['Mayor, Chico', 'Mayor, Grande']);
    expect(mayor.members[0]).toMatchObject({ monthsOwed: 3, tira: 'FFDDDFFFFFFF', uncategorized: false, debtCents: 63_000n });
    expect(mayor.members[1]).toMatchObject({ uncategorized: true });
    expect(mayor.members[0]!.enrollments[0]).toMatchObject({ disciplineName: 'Fútbol', category: 'Novena' });
    expect(page.families[1]!.members).toHaveLength(1);
  });

  it('el cursor es estable aun con valores de orden iguales: ni repite ni saltea', T, async () => {
    for (const sort of ['debt', 'months', 'name', 'oldest'] as const) {
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let guard = 0; guard < 10; guard += 1) {
        const page = await c.as((tx) => listDebtorFamilies(tx, c.orgId, { sort, limit: 3, cursor }, { today: TODAY }));
        seen.push(...page.families.map((f) => f.accountId));
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
      expect(seen, sort).toHaveLength(8);
      expect(new Set(seen).size, sort).toBe(8);
      const whole = await c.as((tx) => listDebtorFamilies(tx, c.orgId, { sort, limit: 200 }, { today: TODAY }));
      expect(seen, sort).toEqual(whole.families.map((f) => f.accountId));
    }
  });

  it('filtra por sin categoría, meses, aviso, teléfono y promesa vencida; busca por familia o por integrante', T, async () => {
    const list = (filter: Parameters<typeof listDebtorFamilies>[2]) =>
      c.as((tx) => listDebtorFamilies(tx, c.orgId, { year: 2026, ...filter }, { today: TODAY })).then((p) => p.families);
    expect((await list({ uncategorized: true })).map((f) => f.name)).toEqual(['Familia Mayor']);
    expect((await list({ uncategorized: true }))[0]!.matchedOverdueCents).toBe(60_000n); // lo de fútbol del integrante sin categoría
    expect(await list({ minMonthsOwed: 4 })).toHaveLength(0);
    expect(await list({ minMonthsOwed: 3, maxMonthsOwed: 3 })).toHaveLength(8);
    expect((await list({ search: 'mayor' })).map((f) => f.name)).toEqual(['Familia Mayor']);
    expect((await list({ search: 'grande' })).map((f) => f.name)).toEqual(['Familia Mayor']); // por un integrante
    expect((await list({ search: 'igual3 uno' })).map((f) => f.name)).toEqual(['Familia Igual3']);
    expect((await list({ category: 'novena' })).length).toBe(8);
    expect((await list({ disciplineId: w.voley })).length).toBe(0);

    // Avisos: sin teléfono (Igual6), sin avisar (los que tienen teléfono y nadie avisó), avisadas, promesa vencida.
    expect((await list({ notice: 'no-phone' })).map((f) => f.name)).toEqual(['Familia Igual6']);
    expect(await list({ notice: 'unnoticed' })).toHaveLength(7);
    await c.as(async (tx) => recordNotice(tx, c.orgId, families[0]!.accountId, { channel: 'WHATSAPP' }, c.userId));
    expect((await list({ notice: 'noticed' })).map((f) => f.name)).toEqual(['Familia Igual0']);
    expect(await list({ notice: 'unnoticed' })).toHaveLength(6);
    const noticed = (await list({ notice: 'noticed' }))[0]!;
    expect(noticed.lastNotice).toMatchObject({ channel: 'WHATSAPP', userId: c.userId });
    await c.as((tx) => recordPromise(tx, c.orgId, families[1]!.accountId, { promisedOn: date('2026-06-22'), amountCents: 5_000n }, c.userId, '2026-06-20'));
    expect(await list({ notice: 'promise-overdue' })).toHaveLength(0);
    const later = await c.as((tx) => listDebtorFamilies(tx, c.orgId, { notice: 'promise-overdue' }, { today: '2026-06-30' }));
    expect(later.families.map((f) => f.name)).toEqual(['Familia Igual1']);
    expect(later.families[0]!.promise).toMatchObject({ status: 'OVERDUE', amountCents: 5_000n });
  });

  it('los totales por meses respetan los filtros, salen enteros aunque la página sea chica y suman el total', T, async () => {
    const page = (filter: Parameters<typeof listDebtorFamilies>[2], today = TODAY) =>
      c.as((tx) => listDebtorFamilies(tx, c.orgId, filter, { today }));
    const all = await page({ limit: 2 });
    expect(all.tabs!.byMonths).toEqual([{ months: 3, families: 8, people: all.totalPeople, overdueCents: all.totalOverdueCents }]);
    expect(all.tabs!.all).toEqual({ families: 8, people: all.totalPeople, overdueCents: all.totalOverdueCents });
    // Elegir una pestaña cambia la lista, no los totales de las otras.
    const empty = await page({ minMonthsOwed: 1, maxMonthsOwed: 1 });
    expect(empty.total).toBe(0);
    expect(empty.tabs).toEqual(all.tabs);
    // Los otros filtros sí los cambian.
    expect((await page({ search: 'mayor' })).tabs!.all).toMatchObject({ families: 1, overdueCents: 126_000n });
    // Quien solo debe un cargo suelto no debe ningún mes: tiene su grupo, para que la suma cierre.
    const loose = await fam(c, w, 'Suelta', [{ first: 'Solo', birth: '2014-06-01' }]);
    await db.charge.create({ data: { organizationId: c.orgId, accountId: loose.accountId, type: 'REGISTRATION', concept: 'Matrícula', amountCents: 700n, dueDate: date('2026-05-02') } });
    const withLoose = await page({});
    expect(withLoose.tabs!.byMonths[0]).toEqual({ months: 0, families: 1, people: 1, overdueCents: 700n });
    expect(withLoose.tabs!.all.families).toBe(9);
    expect((await page({ maxMonthsOwed: 0 })).families.map((f) => f.name)).toEqual(['Familia Suelta']);
    // Con cursor no se recalculan.
    expect((await page({ limit: 2, cursor: all.nextCursor! })).tabs).toBeNull();
  });

  it('el teléfono solo viaja si quien consulta puede verlo', T, async () => {
    const hidden = await c.as((tx) => listDebtorFamilies(tx, c.orgId, {}, { today: TODAY, includePhone: false }));
    expect(hidden.families.every((f) => f.phone === null)).toBe(true);
    expect(hidden.families.filter((f) => f.hasPhone)).toHaveLength(8);
  });

  it('de entrada, primero más meses y después más monto; por monto se puede pedir', T, async () => {
    // Un cargo sin mes: con los mismos meses, sube por monto.
    await c.as((tx) => createCharge(tx, c.orgId, { accountId: families[3]!.accountId, type: 'EXTRAORDINARY', concept: 'Rifa', amountCents: 100n, dueDate: date('2026-03-01') }, c.userId));
    // Y otra cuenta debe más que nadie, pero de una sola vez: por monto va primera; por meses, detrás de todas las que deben meses.
    const once = await fam(c, w, 'Suelta', [{ first: 'Uno', birth: '2014-06-01' }]);
    await c.as((tx) => createCharge(tx, c.orgId, { accountId: once.accountId, type: 'EXTRAORDINARY', concept: 'Rotura', amountCents: 900_000n, dueDate: date('2026-03-01') }, c.userId));
    const first = async (sort?: 'debt') => (await c.as((tx) => listDebtorFamilies(tx, c.orgId, { sort }, { today: TODAY }))).families.map((f) => [f.monthsOwed, f.overdueCents] as const);
    const rows = await first();
    expect(rows[0]).toEqual([3, 126_000n]);
    expect(rows[1]).toEqual([3, 63_100n]);
    expect(rows).toEqual([...rows].sort((x, y) => y[0] - x[0] || Number(y[1] - x[1])));
    expect(rows[8]).toEqual([0, 900_000n]); // después de las ocho que deben tres meses
    expect((await first('debt'))[0]).toEqual([0, 900_000n]);
    expect((await first('debt')).map((r) => r[1])).toEqual([...rows.map((r) => r[1])].sort((x, y) => Number(y - x)));
  });
});

describe('inicio del club', () => {
  it('tareas, avance del mes contra el mes anterior a la misma altura, falta y resumen', T, async () => {
    const c = await club('Inicio');
    const w = await world(c);
    const accounts: Awaited<ReturnType<typeof fam>>[] = [];
    const phones = ['221 555-0001', '221 555-0002', '221 555-0003', null];
    for (const [i, phone] of phones.entries()) {
      accounts.push(await fam(c, w, `Casa${i + 1}`, [{ first: 'Uno', birth: '2014-06-01' }], phone));
    }
    await issue(c, await period(c, 5));
    await issue(c, await period(c, 6));
    await pay(c, accounts[0]!.accountId, 2_000n, '2026-05-18T15:00:00.000Z'); // mayo y junio de la casa 1
    await pay(c, accounts[1]!.accountId, 1_000n, '2026-05-15T15:00:00.000Z'); // mayo de la casa 2
    await c.as((tx) => recordNotice(tx, c.orgId, accounts[1]!.accountId, { channel: 'PHONE' }, c.userId));
    await c.as((tx) => recordPromise(tx, c.orgId, accounts[2]!.accountId, { promisedOn: date('2026-06-15'), amountCents: 2_000n }, c.userId, '2026-06-12'));
    await db.transfer.create({
      data: { organizationId: c.orgId, description: 'Transferencia sin identificar', amountCents: 5_000n, occurredOn: date('2026-06-18'), externalReference: randomUUID() },
    });
    const home = await c.as((tx) => getClubHome(tx, c.orgId, { today: TODAY }));
    expect(home.month).toEqual({ year: 2026, month: 6 });
    expect(home.tasks).toEqual({
      unidentifiedTransfers: { count: 1, totalCents: 5_000n },
      overduePromises: 1, // la casa 3 prometió para el 15
      unnoticedPeople: 1, // la casa 3 tiene teléfono y nadie la avisó (la 2 sí, y la 1 no debe nada)
      noPhonePeople: 1, // la casa 4
      debtorPeople: 3,
      debtorFamilies: 3,
    });
    expect(home.progress).toMatchObject({ percent: 25, previousPercent: 50, deltaPoints: -25, chargedCents: 4_000n });
    expect(home.collection).toMatchObject({
      collectedCents: 1_000n, missingThisMonthCents: 3_000n, missingPreviousMonthsCents: 2_000n,
    });
    expect(home.disciplines).toEqual([]);
  });

  it('la cuota del mes da lo mismo en Inicio que en Cuotas: cuenta por período, y los cargos sueltos van aparte', T, async () => {
    const c = await club('Inicio Cuotas');
    const w = await world(c);
    const [a, b, d] = [
      await fam(c, w, 'Una', [{ first: 'Uno', birth: '2014-06-01' }]), await fam(c, w, 'Dos', [{ first: 'Dos', birth: '2014-06-01' }]),
      await fam(c, w, 'Tres', [{ first: 'Tres', birth: '2014-06-01' }]),
    ];
    // Mayo vence en junio y junio vence en julio: por vencimiento, junio mostraría los números de mayo.
    const dueIn = (month: number, due: string) => c.as(async (tx) => (await createBillingPeriod(tx, c.orgId, { year: 2026, month, dueDate: date(due) })).id);
    const may = await dueIn(5, '2026-06-05');
    const june = await dueIn(6, '2026-07-05');
    await issue(c, may);
    await issue(c, june);
    const loose = (accountId: string, amountCents: bigint, dueDate: string) =>
      c.as((tx) => createCharge(tx, c.orgId, { accountId, type: 'EXTRAORDINARY', concept: 'Rifa', amountCents, dueDate: date(dueDate) }, c.userId));
    await loose(b.accountId, 700n, '2026-06-20');
    await loose(d.accountId, 90n, '2026-05-20');
    await pay(c, a.accountId, 1_400n, '2026-05-15T15:00:00.000Z'); // mayo entero y 400 de junio, por adelantado
    const cancelled = await db.charge.findFirstOrThrow({ where: { organizationId: c.orgId, accountId: d.accountId, billingPeriodId: june } });
    await c.as((tx) => adjustCharge(tx, c.orgId, cancelled.id, { type: 'VOID', reason: 'Baja' }, c.userId));

    const home = await c.as((tx) => getClubHome(tx, c.orgId, { today: TODAY }));
    const totals = await c.as((tx) => periodTotals(tx, c.orgId));
    const shown = (id: string) => { const t = totals.get(id)!; return [t.issuedCents, t.collectedCents, t.outstandingCents]; };
    expect([home.progress.chargedCents, home.collection.collectedCents, home.collection.missingThisMonthCents]).toEqual(shown(june));
    expect(shown(june)).toEqual([2_000n, 400n, 1_600n]);
    expect(home.progress.percent).toBe(20);
    // El mes anterior también va por período.
    expect([home.progress.previousChargedCents, home.progress.previousCollectedCents]).toEqual(shown(may).slice(0, 2));
    expect(home.socialFee.monthPercent).toBe(20);
    // Nada se pierde: la rifa de junio figura aparte, y lo de mayo (dos cuotas y una rifa) es deuda anterior.
    expect(home.collection).toMatchObject({ otherMissingThisMonthCents: 700n, missingPreviousMonthsCents: 2_090n });
  });

  it('la plata que entró en el mes va por fecha de pago en Argentina, de la cuota que sea, y sin lo revertido', T, async () => {
    const c = await club('Inicio Entró');
    const w = await world(c);
    const f = await fam(c, w, 'Entró', [{ first: 'Uno', birth: '2014-06-01' }]);
    await issue(c, await period(c, 5));
    await issue(c, await period(c, 6));
    await pay(c, f.accountId, 300n, '2026-06-01T02:59:00.000Z'); // todavía 31 de mayo en Argentina
    await pay(c, f.accountId, 500n, '2026-06-01T03:01:00.000Z'); // ya es 1 de junio, y paga mayo
    await pay(c, f.accountId, 70n, '2026-06-10T15:00:00.000Z');
    const wrong = await db.payment.findFirstOrThrow({ where: { organizationId: c.orgId, amountCents: 70n } });
    await db.paymentReversal.create({ data: { organizationId: c.orgId, paymentId: wrong.id, userId: c.userId, reason: 'Era de otra familia' } });
    const home = await c.as((tx) => getClubHome(tx, c.orgId, { today: TODAY }));
    expect(home.collection).toMatchObject({ receivedThisMonthCents: 500n, collectedCents: 0n });
  });

  it('las disciplinas de peor a mejor y las categorías fuera de lo normal, con la regla escrita', T, async () => {
    const c = await club('Inicio Disc');
    const w = await world(c);
    for (let i = 0; i < 6; i += 1) {
      const f = await fam(c, w, `Fut${i}`, [{ first: 'F', birth: '2014-06-01' }]);
      await enrollIn(c, f.people[0]!.id, w.futbol, w.liga, '2026-05-01');
      const v = await fam(c, w, `Vol${i}`, [{ first: 'V', birth: '2014-06-01' }]);
      await enrollIn(c, v.people[0]!.id, w.voley, w.ligaV, '2026-05-01');
      await issue(c, await c.as((tx) => tx.billingPeriod.findFirst({ where: { organizationId: c.orgId, month: 5 }, select: { id: true } }).then((p) => p?.id)).then(async (id) => id ?? period(c, 5)));
      await pay(c, v.accountId, 16_000n, '2026-05-12T15:00:00.000Z'); // las de vóley pagan todo
    }
    const home = await c.as((tx) => getClubHome(tx, c.orgId, { today: TODAY }));
    expect(home.disciplines.map((d) => d.name)).toEqual(['Fútbol', 'Vóley']);
    expect(home.disciplines[0]).toMatchObject({ enrolled: 6, debtorPeople: 6, overdueRatioBp: 10_000, overdueCents: 120_000n });
    expect(home.disciplines[1]).toMatchObject({ overdueRatioBp: 0, debtorPeople: 0 });
    expect(home.outliers.map((o) => `${o.disciplineName} ${o.category}`)).toEqual(['Fútbol Novena']);
    expect(home.outlierRule).toContain('al menos 5 inscriptos');
  });

  it('las disciplinas, la cuota social y lo cobrado a la familia entera suman la deuda vencida del club', T, async () => {
    const c = await club('Inicio Suma');
    const w = await world(c);
    const f = await fam(c, w, 'Suma', [{ first: 'Ana', birth: '2014-06-01' }, { first: 'Bruno', birth: '2012-06-01' }]);
    await enrollIn(c, f.people[0]!.id, w.futbol, w.liga, '2026-05-01');
    await issue(c, await period(c, 5));
    await db.charge.create({
      data: { organizationId: c.orgId, accountId: f.accountId, type: 'REGISTRATION', concept: 'Matrícula', amountCents: 7_000n, dueDate: date('2026-05-10') },
    });
    const home = await c.as((tx) => getClubHome(tx, c.orgId, { today: TODAY }));
    const debtors = await c.as((tx) => listDebtorFamilies(tx, c.orgId, {}, { today: TODAY }));
    expect(home.accountCharges).toMatchObject({ overdueCents: 7_000n, debtors: 1, monthPercent: null });
    expect(home.socialFee.debtors).toBe(2);
    expect(home.socialFee.overdueCents).toBeGreaterThan(0n);
    expect(home.disciplines[0]!.overdueCents).toBeGreaterThan(0n);
    const sum = home.disciplines.reduce((total, d) => total + d.overdueCents, 0n) + home.socialFee.overdueCents + home.accountCharges.overdueCents;
    expect(sum).toBe(debtors.totalOverdueCents);
  });
});

describe('correcciones de la revisión de disciplinas', () => {
  it('una cuota anulada no cuenta para el descuento por dos disciplinas ni por hermano', T, async () => {
    const c = await club('Anulada');
    const w = await world(c);
    await c.as(async (tx) => {
      await upsertDiscountRule(tx, c.orgId, 'MULTI_DISCIPLINE', { valueType: 'PERCENT', percentBp: 1_000 }, c.userId);
      await upsertDiscountRule(tx, c.orgId, 'SIBLING', { valueType: 'PERCENT', percentBp: 2_000, siblingScope: 'FAMILY' }, c.userId);
    });
    const f = await fam(c, w, 'Anula', [{ first: 'Uno', birth: '2014-06-01' }, { first: 'Dos', birth: '2015-02-01' }]);
    // `fam` devuelve los integrantes por nombre: primero "Dos" (nacido en 2015), después "Uno" (2014, el mayor).
    const [dos, uno] = f.people.map((p) => p.id) as [string, string];
    await enrollIn(c, uno, w.futbol, w.liga, '2026-04-01');
    const apr = await period(c, 4);
    await issue(c, apr);
    const futbolDeUno = await db.charge.findFirstOrThrow({ where: { organizationId: c.orgId, billingPeriodId: apr, personId: uno, disciplineId: w.futbol } });
    await c.as((tx) => adjustCharge(tx, c.orgId, futbolDeUno.id, { type: 'VOID', reason: 'Se cargó mal' }, c.userId));
    // Se inscribe a la segunda disciplina de Uno y a Dos en vóley, y se vuelve a emitir abril.
    await enrollIn(c, uno, w.voley, w.ligaV, '2026-04-15');
    await enrollIn(c, dos, w.voley, w.ligaV, '2026-04-15');
    const plan = await c.as((tx) => import('./discipline-billing.service').then((m) => m.planDisciplineFees(tx, c.orgId, apr)));
    const voleyDeUno = plan.items.find((i) => i.personId === uno && i.disciplineId === w.voley)!;
    const voleyDeDos = plan.items.find((i) => i.personId === dos && i.disciplineId === w.voley)!;
    // La de fútbol de Uno está anulada: vóley es la única disciplina que paga Uno, así que no hay descuento
    // por dos disciplinas, y con la misma cuota paga completo el mayor (Uno).
    expect(voleyDeUno.discounts).toEqual([]);
    expect(voleyDeDos.discounts.map((d) => d.kind)).toEqual(['SIBLING']);
  });

  it('un período emitido por cuenta se completa para quien quedó sin cobrar, sin cobrar dos veces a nadie', T, async () => {
    const c = await club('Modo');
    const w = await world(c);
    const vieja = await fam(c, w, 'Vieja', [{ first: 'Ana', birth: '2014-06-01' }]);
    const p = await period(c, 9);
    const { previewFees } = await import('./fees.service');
    const { issueBillingPeriod } = await import('./billing-periods.service');
    const preview = await c.as((tx) => previewFees(tx, c.orgId, p));
    await c.as((tx) => issueBillingPeriod(tx, c.orgId, p, preview.items, c.userId));
    // El club ya tiene disciplinas (las cargó el world): entra una familia nueva.
    const nueva = await fam(c, w, 'Nueva', [{ first: 'Beto', birth: '2014-06-01' }]);
    const { billingModeOf, planDisciplineFees } = await import('./discipline-billing.service');
    expect(await c.as((tx) => billingModeOf(tx, c.orgId, p))).toBe('ACCOUNT');
    const again = await c.as((tx) => previewFees(tx, c.orgId, p));
    expect(again.items.map((i) => i.accountId)).toEqual([nueva.accountId]);
    // Por el otro modo el resumen no da 409 y tampoco vuelve a cobrar a la cuenta de Ana.
    const plan = await c.as((tx) => planDisciplineFees(tx, c.orgId, p));
    expect(plan.items.some((i) => i.accountId === vieja.accountId)).toBe(false);
  });
});

describe('al cambiar de temporada', () => {
  it('avisa quién queda sin categoría y qué excepciones ya no rigen, y las copia', T, async () => {
    const c = await club('Temporada');
    const w = await world(c);
    const { seasonChangeWarnings, copyCategoryExceptions } = await import('../sports/season-change.service');
    const { setCategoryException, listPersonEnrollments, clearCategoryException } = await import('../sports/enrollments.service');
    const f = await fam(c, w, 'Cambio', [{ first: 'Ana', birth: '2014-06-01' }, { first: 'Beto', birth: '2012-06-01' }]);
    const [ana, beto] = f.people.map((p) => p.id) as [string, string];
    await enrollIn(c, ana, w.futbol, w.liga, '2026-03-01');
    const enrBeto = await enrollIn(c, beto, w.futbol, w.liga, '2026-03-01');
    const novena = await db.categoryEquivalence.findFirstOrThrow({ where: { leagueId: w.liga, seasonId: w.season } });
    await c.as((tx) => setCategoryException(tx, c.orgId, enrBeto.id, { equivalenceId: novena.id, reason: 'Juega con los más chicos' }, c.userId));
    // Temporada 2027: la tabla corrida un año, todavía sin confirmar.
    const s2027 = await c.as(async (tx) => {
      const s = await createSeason(tx, c.orgId, { year: 2027 }, c.userId);
      await addEquivalence(tx, c.orgId, w.liga, s.id, { name: 'Novena', birthYearFrom: 2015, birthYearTo: 2016 }, c.userId);
      await confirmEquivalences(tx, c.orgId, w.liga, s.id, c.userId);
      return s.id;
    });
    const warnings = await c.as((tx) => seasonChangeWarnings(tx, c.orgId, w.liga, s2027));
    // Ana (2014) deja de entrar en Novena; Beto (2012) nunca entró, pero su excepción era de 2026.
    expect(warnings.withoutCategory.items.map((i) => i.name)).toEqual(['Cambio, Ana', 'Cambio, Beto']);
    expect(warnings.manualExceptions.items).toMatchObject([{ name: 'Cambio, Beto', categoryName: 'Novena', reason: 'Juega con los más chicos', copyable: true }]);
    const copied = await c.as((tx) => copyCategoryExceptions(tx, c.orgId, w.liga, { toSeasonId: s2027 }, c.userId));
    expect(copied).toMatchObject({ copiedCount: 1, skipped: [] });
    // Copiar no cambia la temporada vieja: en 2026 y en 2027 sigue siendo la excepción.
    for (const seasonId of [w.season, s2027]) {
      const own = await c.as((tx) => listPersonEnrollments(tx, c.orgId, beto, seasonId));
      expect(own.enrollments[0]).toMatchObject({ category: { name: 'Novena', isException: true }, exceptionReason: 'Juega con los más chicos' });
    }
    expect(await c.as((tx) => copyCategoryExceptions(tx, c.orgId, w.liga, { toSeasonId: s2027 }, c.userId))).toMatchObject({ copiedCount: 0 });
    const after = await c.as((tx) => seasonChangeWarnings(tx, c.orgId, w.liga, s2027));
    expect(after.withoutCategory.items.map((i) => i.name)).toEqual(['Cambio, Ana']);
    expect(after.manualExceptions.total).toBe(0);
    expect(await db.auditLog.count({ where: { organizationId: c.orgId, entityId: enrBeto.id, action: 'copy-category-exception' } })).toBe(1);
    // Con 2027 vigente, quitar saca la de 2027 y la de 2026 queda como historia; repetirlo tampoco la toca.
    const exception = async (seasonId: string) =>
      (await c.as((tx) => listPersonEnrollments(tx, c.orgId, beto, seasonId))).enrollments[0]!.category?.isException ?? false;
    for (let i = 0; i < 2; i += 1) {
      await c.as((tx) => clearCategoryException(tx, c.orgId, enrBeto.id, c.userId, '2027-04-01'));
      expect([await exception(w.season), await exception(s2027)]).toEqual([true, false]);
    }
    // Con 2026 vigente se quita la de 2026.
    await c.as((tx) => clearCategoryException(tx, c.orgId, enrBeto.id, c.userId, '2026-12-27'));
    expect([await exception(w.season), await exception(s2027)]).toEqual([false, false]);
  });
});

describe('aislamiento: el socio ve solo su familia y cada club solo lo suyo', () => {
  let app: Express;
  let tokens: Awaited<ReturnType<typeof createTokens>>;
  let owner: TestUser;
  let a: Club;
  let b: Club;
  let wA: World;
  let propia: Awaited<ReturnType<typeof fam>>;
  let ajena: Awaited<ReturnType<typeof fam>>;
  let socio: TestUser;
  let socioUserId: string;
  beforeAll(async () => {
    tokens = await createTokens();
    app = createApp({ auth: { runtimeClient: runtime, keys: tokens.keys } });
    a = await club('Aisla A');
    b = await club('Aisla B');
    wA = await world(a);
    owner = await createUser(tokens, 'duena-libreta');
    await db.user.create({ data: { authUserId: owner.authUserId, email: owner.email } }).then((u) =>
      db.organizationMembership.create({ data: { organizationId: a.orgId, userId: u.id, role: 'OWNER' } }));
    authUsers.push(owner.authUserId);
    propia = await fam(a, wA, 'Propia', [{ first: 'Mia', birth: '2014-06-01' }]);
    ajena = await fam(a, wA, 'Ajena', [{ first: 'Otra', birth: '2014-06-01' }]);
    await enrollIn(a, propia.people[0]!.id, wA.futbol, wA.liga, '2026-01-01');
    await enrollIn(a, ajena.people[0]!.id, wA.futbol, wA.liga, '2026-01-01');
    for (const m of [1, 2]) await issue(a, await period(a, m));
    await pay(a, propia.accountId, 21_000n, '2026-01-12T15:00:00.000Z');
    await recordNotice; // (referencia para el linter: se usa en otros bloques)
    socio = await createUser(tokens, 'socio-libreta');
    authUsers.push(socio.authUserId);
    const user = await db.user.create({ data: { authUserId: socio.authUserId, email: socio.email } });
    socioUserId = user.id;
    await db.personUserLink.create({ data: { organizationId: a.orgId, personId: propia.people[0]!.id, userId: user.id, relation: 'TITULAR' } });
  }, 180_000);

  it('el socio ve la libreta de su familia, sin notas ni usuarios del club', T, async () => {
    const api = apiAs(app, socio, a.orgId);
    const res = await api.get(`/me/people/${propia.people[0]!.id}/libreta?year=2026`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const fut = res.body.people[0].lines.find((l: { name: string }) => l.name === 'Fútbol');
    expect(fut.months[0]).toMatchObject({ state: 'PAID', paidOn: '2026-01-12', remainingCents: 0 });
    expect(fut.months[1]).toMatchObject({ state: 'DUE' });
    const family = await api.get(`/me/accounts/${propia.accountId}/libreta?year=2026`);
    expect(family.status).toBe(200);
    expect(family.body.people).toHaveLength(1);
    expect(JSON.stringify(res.body)).not.toMatch(/userId|byEmail|note|phone/);
  });

  it('otra familia del mismo club, otro club y una persona inexistente responden lo mismo: 404', T, async () => {
    const api = apiAs(app, socio, a.orgId);
    for (const path of [`/me/people/${ajena.people[0]!.id}/libreta`, `/me/accounts/${ajena.accountId}/libreta`, `/me/people/${randomUUID()}/libreta`]) {
      const res = await api.get(path);
      expect(res.status, path).toBe(404);
    }
    // En otro club donde no tiene vínculo, ni siquiera entra.
    expect((await apiAs(app, socio, b.orgId).get(`/me/people/${propia.people[0]!.id}/libreta`)).status).toBe(404);
    // El socio no llega a las rutas del club.
    for (const path of ['/home', '/debtors/families', `/accounts/${propia.accountId}/collection`, `/people/${propia.people[0]!.id}/libreta`]) {
      expect((await apiAs(app, socio, a.orgId).get(path)).status, path).toBeGreaterThanOrEqual(401);
    }
  });

  it('en la base, el socio no lee quién cargó un cargo ni quién revirtió un pago, ni los avisos y promesas', T, async () => {
    const asMember = <R>(fn: (tx: TenantTransaction) => Promise<R>) => withMember(a.orgId, socioUserId, fn, runtime);
    for (const [table, column] of [['charges', 'created_by_user_id'], ['payment_reversals', 'user_id']] as const) {
      await expect(asMember((tx) => tx.$queryRawUnsafe(`SELECT ${column} FROM ${table}`)), `${table}.${column}`).rejects.toThrow(/permission denied/);
      await expect(asMember((tx) => tx.$queryRawUnsafe(`SELECT 1 FROM ${table} WHERE ${column} IS NOT NULL`)), `WHERE ${column}`).rejects.toThrow(/permission denied/);
      await expect(asMember((tx) => tx.$queryRawUnsafe(`SELECT * FROM ${table}`)), `* ${table}`).rejects.toThrow(/permission denied/);
    }
    for (const [table, column] of [
      ['enrollments', 'exception_reason'], ['enrollments', 'created_by_user_id'], ['enrollments', 'ended_by_user_id'],
      ['category_equivalences', 'confirmed_by_user_id'],
    ] as const) {
      await expect(asMember((tx) => tx.$queryRawUnsafe(`SELECT ${column} FROM ${table}`)), `${table}.${column}`).rejects.toThrow(/permission denied/);
      await expect(asMember((tx) => tx.$queryRawUnsafe(`SELECT * FROM ${table}`)), `* ${table}`).rejects.toThrow(/permission denied/);
    }
    await expect(asMember((tx) => tx.$queryRaw`SELECT * FROM enrollment_season_exceptions`)).rejects.toThrow(/permission denied/);
    expect(await asMember((tx) => tx.enrollment.findMany({ select: { id: true, disciplineId: true } }))).toHaveLength(1);
    await expect(asMember((tx) => tx.$queryRaw`SELECT * FROM collection_notices`)).rejects.toThrow(/permission denied/);
    await expect(asMember((tx) => tx.$queryRaw`SELECT * FROM payment_promises`)).rejects.toThrow(/permission denied/);
    await expect(asMember((tx) => tx.$executeRaw`INSERT INTO collection_notices (organization_id, account_id, channel, created_by_user_id) VALUES (${a.orgId}::uuid, ${propia.accountId}::uuid, 'OTHER', ${socioUserId}::uuid)`))
      .rejects.toThrow(/permission denied/);
    // Lo que sí necesita su pantalla sigue legible, y solo lo de su cuenta.
    const rows = await asMember((tx) => tx.charge.findMany({ select: { id: true, accountId: true, amountCents: true, dueDate: true } }));
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((r) => r.accountId))).toEqual(new Set([propia.accountId]));
    // Y el estado de cuenta del socio, que lee esas tablas, sigue andando.
    const statement = await apiAs(app, socio, a.orgId).get(`/me/accounts/${propia.accountId}/statement`);
    expect(statement.status, JSON.stringify(statement.body)).toBe(200);
    expect(JSON.stringify(statement.body)).not.toContain(a.userId);
  });

  it('el teléfono de la familia solo viaja a quien tiene «Avisar deudores» o «Ver padrón»', T, async () => {
    const staff = await createUser(tokens, 'cobrador-telefono');
    authUsers.push(staff.authUserId);
    const user = await db.user.create({ data: { authUserId: staff.authUserId, email: staff.email } });
    const membership = await db.organizationMembership.create({ data: { organizationId: a.orgId, userId: user.id, role: 'ADMIN' } });
    const phonesWith = async (permissions: Permission[]) => {
      await db.membershipPermission.deleteMany({ where: { membershipId: membership.id } });
      await db.membershipPermission.createMany({
        data: permissions.map((permission) => ({ organizationId: a.orgId, membershipId: membership.id, permission })),
      });
      const res = await apiAs(app, staff, a.orgId).get('/debtors/families');
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.families.length).toBeGreaterThan(0);
      expect(res.body.families.every((f: { hasPhone: boolean }) => f.hasPhone)).toBe(true);
      const history = await apiAs(app, staff, a.orgId).get(`/accounts/${propia.accountId}/collection`);
      expect(history.status, JSON.stringify(history.body)).toBe(200);
      const allowed = permissions.includes('members.view') || permissions.includes('debtors.notify');
      expect(history.body.phone).toBe(allowed ? '221 555-0001' : null);
      return res.body.families.map((f: { phone: string | null }) => f.phone);
    };
    expect((await phonesWith(['finance.view'])).every((p: string | null) => p === null)).toBe(true);
    expect((await phonesWith(['finance.view', 'members.view'])).every((p: string | null) => p === '221 555-0001')).toBe(true);
    expect((await phonesWith(['finance.view', 'debtors.notify'])).every((p: string | null) => p === '221 555-0001')).toBe(true);
  });

  it('la libreta de la familia suma lo mismo que la cuenta corriente: cuota por cuenta, cargo suelto y otros años', T, async () => {
    const f = await fam(a, wA, 'Suelta', [{ first: 'Sol', birth: '2014-06-01' }]);
    const sep = await period(a, 9);
    const base = { organizationId: a.orgId, accountId: f.accountId, createdByUserId: a.userId };
    await db.charge.create({ data: { ...base, billingPeriodId: sep, type: 'FEE', concept: 'Cuota por cuenta', amountCents: 7_000n, dueDate: date('2026-09-10') } });
    await db.charge.create({ data: { ...base, type: 'REGISTRATION', concept: 'Matrícula', amountCents: 3_000n, dueDate: date('2026-03-05') } });
    await db.charge.create({ data: { ...base, type: 'EXTRAORDINARY', concept: 'Viaje 2025', amountCents: 500n, dueDate: date('2025-11-05') } });
    await pay(a, f.accountId, 1_000n, '2026-03-02T15:00:00.000Z');
    const [libreta, statement] = await a.as(async (tx) => [
      await getAccountLibreta(tx, a.orgId, f.accountId, { year: 2026, today: TODAY }),
      await getAccountStatement(tx, a.orgId, f.accountId, TODAY),
    ] as const);
    expect(libreta.accountLine!.name).toBe('De la cuenta');
    expect(libreta.accountLine!.months[2]).toMatchObject({ netCents: 3_000n });
    expect(libreta.accountLine!.months[8]).toMatchObject({ state: 'DUE', remainingCents: 7_000n });
    expect(libreta.otherYears.debtCents).toBe(0n); // el pago canceló primero lo más viejo (2025) y parte de la matrícula
    expect(libreta.totals).toEqual({ debtCents: statement.totals.debtCents, overdueCents: statement.totals.overdueCents });
    expect(libreta.totals.debtCents).toBe(9_500n);
    const next = await a.as((tx) => getAccountLibreta(tx, a.orgId, f.accountId, { year: 2025, today: TODAY }));
    expect(next.otherYears.debtCents).toBe(9_500n);
    expect(next.totals).toEqual(libreta.totals);
  });

  it('las consultas sin loops anidados no dejan la conexión del pool cambiada', T, async () => {
    const single = createPrismaClient(process.env.RUNTIME_DATABASE_URL, { maxConnections: 1 });
    try {
      const settings = () => single.$queryRaw<{ jit: string; nestloop: string; pid: number }[]>`
        SELECT current_setting('jit') AS jit, current_setting('enable_nestloop') AS nestloop, pg_backend_pid() AS pid`;
      const before = await settings();
      await withTenant(a.orgId, (tx) => getAccountLibreta(tx, a.orgId, propia.accountId, { year: 2026 }), single);
      expect(await settings()).toEqual(before);
    } finally {
      await single.$disconnect();
    }
  });

  it('un club no ve ni toca la libreta, los avisos ni los deudores de otro', T, async () => {
    const asB = <R>(fn: (tx: TenantTransaction) => Promise<R>) => b.as(fn);
    await expect(asB((tx) => getPersonLibreta(tx, b.orgId, propia.people[0]!.id, { year: 2026 }))).rejects.toMatchObject({ status: 404 });
    await expect(asB((tx) => getAccountLibreta(tx, b.orgId, propia.accountId, { year: 2026 }))).rejects.toMatchObject({ status: 404 });
    await expect(asB((tx) => recordNotice(tx, b.orgId, propia.accountId, { channel: 'OTHER' }, b.userId))).rejects.toMatchObject({ status: 404 });
    await expect(asB((tx) => recordPromise(tx, b.orgId, propia.accountId, { promisedOn: date('2026-12-30'), amountCents: 1n }, b.userId, '2026-12-26'))).rejects.toMatchObject({ status: 404 });
    expect((await asB((tx) => listDebtorFamilies(tx, b.orgId, {}, { today: TODAY }))).families).toEqual([]);
    expect((await asB((tx) => getClubHome(tx, b.orgId, { today: TODAY }))).tasks.debtorFamilies).toBe(0);
    // Por SQL con el club B, las filas del A no existen y no se puede escribir con el id del A.
    await asB((tx) => tx.$executeRaw`SELECT set_config('app.organization_id', ${b.orgId}, true)`);
    await expect(asB((tx) => tx.$executeRaw`INSERT INTO collection_notices (organization_id, account_id, channel, created_by_user_id) VALUES (${a.orgId}::uuid, ${propia.accountId}::uuid, 'OTHER', ${b.userId}::uuid)`)).rejects.toThrow();
  });

  it('por la API del club: libreta, avisos, promesas, deudores e inicio, con su forma', T, async () => {
    const api = apiAs(app, owner, a.orgId);
    const libreta = await api.get(`/people/${propia.people[0]!.id}/libreta?year=2026`);
    expect(libreta.status, JSON.stringify(libreta.body)).toBe(200);
    expect(libreta.body).toMatchObject({ year: 2026, accountId: propia.accountId });
    expect(libreta.body.people[0].lines.map((l: { name: string }) => l.name)).toEqual(['Cuota social', 'Fútbol']);
    expect(libreta.body.people[0].lines[1].months).toHaveLength(12);
    expect((await api.get(`/people/${propia.people[0]!.id}/libreta?year=1999`)).status).toBe(400);
    const requestId = randomUUID();
    const notice = await api.post(`/accounts/${propia.accountId}/notices`, { channel: 'WHATSAPP', note: 'Se le mandó', requestId });
    expect(notice.status, JSON.stringify(notice.body)).toBe(201);
    expect((await api.post(`/accounts/${propia.accountId}/notices`, { channel: 'WHATSAPP', requestId })).body.id).toBe(notice.body.id);
    expect((await api.post(`/accounts/${propia.accountId}/notices`, { channel: 'FAX' })).status).toBe(400);
    const future = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const promise = await api.post(`/accounts/${propia.accountId}/promises`, { promisedOn: future });
    expect(promise.status, JSON.stringify(promise.body)).toBe(201);
    expect(promise.body).toMatchObject({ status: 'PENDING', amountCents: 21_000 });
    const history = await api.get(`/accounts/${propia.accountId}/collection`);
    expect(history.body.notices[0]).toMatchObject({ channel: 'WHATSAPP', byEmail: expect.stringContaining('@') });
    expect(history.body.promises[0].status).toBe('PENDING');
    const families = await api.get('/debtors/families?limit=1&sort=name&notice=noticed');
    expect(families.status, JSON.stringify(families.body)).toBe(200);
    expect(families.body).toMatchObject({ total: 1, nextCursor: null });
    expect(families.body.families[0]).toMatchObject({ name: 'Familia Propia', hasPhone: true, phone: '221 555-0001', noticed: true });
    expect((await api.get('/debtors/families?cursor=basura')).status).toBe(400);
    const home = await api.get('/home');
    expect(home.status, JSON.stringify(home.body)).toBe(200);
    expect(Object.keys(home.body).sort()).toEqual(['accountCharges', 'collection', 'disciplines', 'month', 'outlierRule', 'outliers', 'progress', 'socialFee', 'tasks', 'today']);
    // Un club ajeno no encuentra la cuenta.
    const other = apiAs(app, owner, b.orgId);
    expect((await other.get(`/accounts/${propia.accountId}/collection`)).status).toBeGreaterThanOrEqual(403);
    await endEnrollment; // (referencia para el linter)
  });
});
