import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { createServices } from '../../config/services';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { drainJobs, enqueueLateFees } from '../../infrastructure/jobs/queue';
import { createJobHandlers } from '../../jobs';
import { parseDateOnly } from '../../shared/utils/dates';
import { adminClient, apiAs, createTokens, createUser, deleteOrganizations, runtimeClient, type TestUser, testDni } from '../../testing/helpers';
import { recordManualPayment, reverseManualPayment } from '../payments/payments.service';
import { addPerson, createAccount, createCategory } from '../people/people.service';
import { endEnrollment, enroll } from '../sports/enrollments.service';
import { addEquivalence, confirmEquivalences, createDiscipline, createLeague, createSeason } from '../sports/sports.service';
import { createBillingPeriod, issueBillingPeriod } from './billing-periods.service';
import { type CollectionRulesInput, updateCollectionRules } from './collection-rules.service';
import { issueDisciplineFees, planDisciplineFees } from './discipline-billing.service';
import { listDebtors } from './debtors.service';
import { listDebtorFamilies } from './families.service';
import { adjustCharge, createCharge, previewFees } from './fees.service';
import { getClubHome, getHomeWithReview } from './home.service';
import { keepLateFee, listLateFeesToReview } from './late-fee-review';
import { applyLateFees } from './late-fees.service';
import { getAccountStatement, lockAccount } from './ledger.service';
import { getAccountLibreta, getPersonLibreta } from './libreta.service';
import { grantScholarship, setDisciplinePrice } from './pricing.service';

/**
 * Recargo por mora y alta a mitad de mes contra Postgres real. Los vencimientos son de 2099: así el día «de hoy» se
 * pasa por parámetro sin que la fecha real de emisión de la cuota pese.
 */
const db = adminClient();
const runtime = runtimeClient();
const date = (value: string) => parseDateOnly(value, 'fecha');
const orgs: string[] = [];
const authUsers: string[] = [];
const T = { timeout: 60_000 };

async function club(name: string) {
  const org = await db.organization.create({ data: { name, slug: `rules-${randomUUID().slice(0, 12)}` } });
  orgs.push(org.id);
  const authUserId = randomUUID();
  authUsers.push(authUserId);
  const user = await db.user.create({ data: { authUserId, email: `${authUserId}@test.local` } });
  await db.organizationMembership.create({ data: { organizationId: org.id, userId: user.id, role: 'OWNER' } });
  const as = <R>(fn: (tx: TenantTransaction) => Promise<R>) => withTenant(org.id, fn, runtime, { timeoutMs: 60_000 });
  const category = (await as((tx) => createCategory(tx, org.id, { name: 'Activo', amountCents: 31_000n, validFrom: date('2000-01-01') }, user.id))).id;
  return { orgId: org.id, userId: user.id, as, category };
}
type Club = Awaited<ReturnType<typeof club>>;

const member = (c: Club, first = 'Ana', joinedOn = '2090-01-01') =>
  c.as(async (tx) => {
    const account = await createAccount(tx, c.orgId, {
      name: `Familia ${first}`,
      people: [{ firstName: first, lastName: 'Regla', dni: testDni(), categoryId: c.category, joinedOn: date(joinedOn), birthDate: date('2085-05-05') }],
    }, c.userId);
    return { accountId: account.id, personId: (await tx.person.findFirstOrThrow({ where: { accountId: account.id } })).id };
  });

/** Emite la cuota de un mes de 2099 para una cuenta. Vence el día 10. */
const fee = (c: Club, accountId: string, month: number, amountCents = 10_000n) =>
  c.as(async (tx) => {
    const existing = await tx.billingPeriod.findFirst({ where: { organizationId: c.orgId, year: 2099, month } });
    const period = existing ?? (await createBillingPeriod(tx, c.orgId, {
      year: 2099, month, dueDate: date(`2099-${String(month).padStart(2, '0')}-10`),
    }));
    await issueBillingPeriod(tx, c.orgId, period.id, [{ accountId, amountCents, concept: `Cuota ${month}/2099` }], c.userId);
    return (await tx.charge.findFirstOrThrow({ where: { accountId, billingPeriodId: period.id, type: 'FEE' } })).id;
  });

const rules = (c: Club, input: CollectionRulesInput, today = '2099-01-01') =>
  c.as((tx) => updateCollectionRules(tx, c.orgId, input, c.userId, today));
const percent = (percentBp: number, daysAfterDue = 5) => ({ lateFee: { enabled: true, type: 'PERCENT' as const, percentBp, daysAfterDue } });
const run = (c: Club, today: string) => c.as((tx) => applyLateFees(tx, c.orgId, today));
const fees = (accountId: string) => db.charge.findMany({ where: { accountId, type: 'LATE_FEE' }, orderBy: { dueDate: 'asc' } });
const pay = (c: Club, accountId: string, amountCents: bigint, paidAt: string) =>
  c.as((tx) => recordManualPayment(tx, c.orgId, {
    accountId, amountCents, method: 'CASH', paidAt: new Date(paidAt), externalReference: null, notes: null,
  }, c.userId, { acceptExcess: true }));
const statement = (c: Club, accountId: string, today: string) => c.as((tx) => getAccountStatement(tx, c.orgId, accountId, today));

afterAll(async () => {
  await deleteOrganizations(db, orgs);
  await db.user.deleteMany({ where: { authUserId: { in: authUsers } } });
  await Promise.all([db.$disconnect(), runtime.$disconnect()]);
});

describe('recargo por mora', () => {
  let c: Club;
  beforeAll(async () => {
    c = await club('Mora');
    await rules(c, percent(1000));
  }, 60_000);

  it('apagado por defecto: no genera nada', T, async () => {
    const off = await club('Mora apagada');
    const { accountId } = await member(off);
    await fee(off, accountId, 1);
    expect(await run(off, '2099-06-01')).toEqual({ createdCount: 0, totalCents: 0n });
  });

  it('cargo aparte a los N días, sobre lo que falta, una sola vez, sin recargo sobre recargo', T, async () => {
    const { accountId } = await member(c);
    const feeId = await fee(c, accountId, 1);
    await pay(c, accountId, 4_000n, '2099-01-05T12:00:00Z');
    expect((await run(c, '2099-01-14')).createdCount).toBe(0);
    await run(c, '2099-01-15');
    await run(c, '2099-01-16');
    await run(c, '2099-03-01');
    const [only, ...rest] = await fees(accountId);
    expect(rest).toEqual([]);
    expect(only).toMatchObject({ sourceChargeId: feeId, amountCents: 600n, concept: 'Recargo por mora: Cuota 1/2099' });
    expect(only!.dueDate).toEqual(date('2099-01-15'));
    expect((await db.charge.findUniqueOrThrow({ where: { id: feeId } })).amountCents).toBe(10_000n);
    expect((await statement(c, accountId, '2099-01-16')).totals.debtCents).toBe(6_600n);
    expect(await db.auditLog.count({ where: { organizationId: c.orgId, action: 'late-fee', entityId: only!.id, userId: null } })).toBe(1);
  });

  it('corridas simultáneas no duplican, y la base rechaza un segundo recargo de la misma cuota', T, async () => {
    const { accountId } = await member(c, 'Beto');
    const feeId = await fee(c, accountId, 2);
    await Promise.all([run(c, '2099-02-20'), run(c, '2099-02-20'), run(c, '2099-02-20')]);
    const own = await fees(accountId);
    expect(own).toHaveLength(1);
    const { billingPeriodId } = await db.charge.findUniqueOrThrow({ where: { id: feeId } });
    const data = {
      organizationId: c.orgId, accountId, billingPeriodId, type: 'LATE_FEE' as const, amountCents: 1n, dueDate: date('2099-03-01'),
    };
    await expect(c.as((tx) => tx.charge.create({ data: { ...data, concept: 'Otro', sourceChargeId: feeId } })))
      .rejects.toThrow(/Unique constraint/);
    await expect(c.as((tx) => tx.charge.create({ data: { ...data, concept: 'Recargo al recargo', sourceChargeId: own[0]!.id } })))
      .rejects.toThrow(/sale de una cuota/);
  });

  it('no es retroactivo: ni al encender ni al volver a encender; cambiar el monto no mueve la fecha', T, async () => {
    const late = await club('Mora tarde');
    const { accountId } = await member(late);
    await fee(late, accountId, 1); // vence 10/01
    await rules(late, percent(1000, 1), '2099-01-11'); // ya estaba vencida
    await fee(late, accountId, 2); // vence 10/02
    await run(late, '2099-02-20');
    expect((await fees(accountId)).map((f) => f.concept)).toEqual(['Recargo por mora: Cuota 2/2099']);
    expect((await rules(late, percent(2000, 1), '2099-05-01')).lateFee.enabledOn).toBe('2099-01-11');
    await rules(late, { lateFee: { enabled: false } }, '2099-03-01');
    await fee(late, accountId, 3); // vence 10/03, con la regla apagada
    await rules(late, percent(1000, 1), '2099-04-01');
    await run(late, '2099-04-02');
    expect(await fees(accountId)).toHaveLength(1);
  });

  it('becas: sobre el neto, y nada si la cuota quedó en cero o está paga', T, async () => {
    const { accountId } = await member(c, 'Caro');
    const half = await fee(c, accountId, 3);
    const full = await fee(c, accountId, 4);
    await fee(c, accountId, 5);
    await c.as(async (tx) => {
      await adjustCharge(tx, c.orgId, half, { type: 'DISCOUNT', amountCents: 5_000n, reason: 'Beca media' }, c.userId);
      await adjustCharge(tx, c.orgId, full, { type: 'DISCOUNT', amountCents: 10_000n, reason: 'Beca total' }, c.userId);
    });
    // 15.000 cubren marzo (5.000 netos) y mayo (abril quedó en cero).
    await pay(c, accountId, 15_000n, '2099-03-01T12:00:00Z');
    await run(c, '2099-06-01');
    expect(await fees(accountId)).toHaveLength(0);

    const beca = await member(c, 'Dani');
    const id = await fee(c, beca.accountId, 3);
    await c.as((tx) => adjustCharge(tx, c.orgId, id, { type: 'DISCOUNT', amountCents: 5_000n, reason: 'Beca media' }, c.userId));
    await run(c, '2099-06-01');
    expect((await fees(beca.accountId)).map((f) => f.amountCents)).toEqual([500n]);
  });

  it('un pago cargado después con fecha anterior: el recargo queda marcado y se anula con contraasiento', T, async () => {
    const { accountId } = await member(c, 'Eli');
    await fee(c, accountId, 6);
    await run(c, '2099-06-15');
    const [lateFee] = await fees(accountId);
    await pay(c, accountId, 10_000n, '2099-06-09T12:00:00Z');
    const view = await statement(c, accountId, '2099-06-20');
    const charge = view.charges.find((x) => x.id === lateFee!.id)!;
    expect(charge).toMatchObject({ outstandingCents: 1_000n, lateFee: { sourcePaidInTime: true } });
    await c.as((tx) => adjustCharge(tx, c.orgId, lateFee!.id, { type: 'VOID', reason: 'Pagó en término' }, c.userId));
    await run(c, '2099-07-01');
    expect(await fees(accountId)).toHaveLength(1);
    expect((await statement(c, accountId, '2099-07-01')).totals.debtCents).toBe(0n);
  });

  it('pagar antes de la corrida evita el recargo; revertir ese pago lo habilita sobre lo que vuelve a faltar', T, async () => {
    const { accountId } = await member(c, 'Fede');
    await fee(c, accountId, 7);
    const { payment } = await pay(c, accountId, 10_000n, '2099-07-12T12:00:00Z');
    await run(c, '2099-07-20');
    expect(await fees(accountId)).toHaveLength(0);
    await c.as((tx) => reverseManualPayment(tx, c.orgId, accountId, payment.id, c.userId, 'Error de carga'));
    await run(c, '2099-07-20');
    expect((await fees(accountId)).map((f) => f.amountCents)).toEqual([1_000n]);
  });

  it('el saldo a favor se aplica antes; el monto fijo se cobra entero', T, async () => {
    const fixed = await club('Mora fija');
    await rules(fixed, { lateFee: { enabled: true, type: 'FIXED', fixedCents: 700n, daysAfterDue: 1 } });
    const { accountId } = await member(fixed);
    await pay(fixed, accountId, 9_999n, '2099-01-01T12:00:00Z');
    await fee(fixed, accountId, 1);
    await run(fixed, '2099-01-11');
    expect((await fees(accountId)).map((f) => f.amountCents)).toEqual([700n]);
  });

  it('anular la cuota anula también su recargo', T, async () => {
    const { accountId } = await member(c, 'Gabi');
    const id = await fee(c, accountId, 8);
    await run(c, '2099-08-20');
    await c.as((tx) => adjustCharge(tx, c.orgId, id, { type: 'VOID', reason: 'Mal emitida' }, c.userId));
    expect((await statement(c, accountId, '2099-08-21')).totals.debtCents).toBe(0n);
  });

  it('el job encola solo los clubes con la regla encendida, y un club no toca a otro', T, async () => {
    const on = await club('Job encendido');
    const off = await club('Job apagado');
    await rules(on, percent(1000, 1), '2001-01-01');
    for (const each of [on, off]) {
      const { accountId } = await member(each);
      // El job usa el día real: una cuota vencida de verdad, con fecha de emisión vieja.
      const period = await db.billingPeriod.create({ data: { organizationId: each.orgId, year: 2001, month: 2, dueDate: date('2001-02-10') } });
      await db.charge.create({
        data: {
          organizationId: each.orgId, accountId, billingPeriodId: period.id, type: 'FEE', concept: 'Vieja', amountCents: 1_000n,
          dueDate: date('2001-02-10'), createdAt: date('2001-02-01'),
        },
      });
    }
    await enqueueLateFees(runtime);
    await enqueueLateFees(runtime);
    expect(await db.job.count({ where: { organizationId: on.orgId, type: 'finance.late-fees' } })).toBe(1);
    expect(await db.job.count({ where: { organizationId: off.orgId, type: 'finance.late-fees' } })).toBe(0);
    await drainJobs(runtime, createJobHandlers(createServices(runtime, {})));
    expect(await db.charge.count({ where: { organizationId: on.orgId, type: 'LATE_FEE' } })).toBe(1);
    expect(await db.charge.count({ where: { organizationId: off.orgId, type: 'LATE_FEE' } })).toBe(0);
    expect((await off.as((tx) => tx.collectionRules.findMany()))).toEqual([]);
  });
});

describe('recargos: orden de pago, libreta, deudores, inicio y revisión', () => {
  let c: Club;
  beforeAll(async () => {
    c = await club('Recargos revisados');
    await rules(c, percent(1000));
  }, 60_000);

  const review = (of: Club = c) => of.as((tx) => listLateFeesToReview(tx, of.orgId));

  it('un solo atraso genera un solo recargo: los pagos cubren primero las cuotas; el elegido se respeta', T, async () => {
    const { accountId } = await member(c, 'Uno');
    await fee(c, accountId, 1);
    await run(c, '2099-01-20');
    for (const month of [2, 3, 4]) {
      await fee(c, accountId, month);
      // El de enero se paga recién en febrero; después, cada cuota en término.
      await pay(c, accountId, 10_000n, `2099-0${month}-05T12:00:00Z`);
      if (month === 2) await pay(c, accountId, 10_000n, '2099-02-05T13:00:00Z');
      await run(c, `2099-0${month}-20`);
    }
    const own = await fees(accountId);
    expect(own).toHaveLength(1);
    expect((await statement(c, accountId, '2099-04-21')).totals.debtCents).toBe(1_000n);
    await fee(c, accountId, 5);
    await c.as((tx) => recordManualPayment(tx, c.orgId, {
      accountId, amountCents: 1_000n, method: 'CASH', paidAt: new Date('2099-05-02T12:00:00Z'), externalReference: null,
      notes: null, chargeId: own[0]!.id,
    }, c.userId));
    const view = await statement(c, accountId, '2099-05-03');
    expect(view.charges.find((x) => x.id === own[0]!.id)).toMatchObject({ outstandingCents: 0n });
    expect(view.totals.debtCents).toBe(10_000n);
  });

  it('el recargo figura en el integrante y el mes, no suma meses que debe y no corre de mes en el inicio', T, async () => {
    const own = await club('Recargo en la libreta');
    await rules(own, percent(1000, 25)); // vence 10/01, recargo 04/02: otro mes
    const { accountId, personId } = await member(own, 'Libre');
    await fee(own, accountId, 1);
    await run(own, '2099-02-10');
    await pay(own, accountId, 10_000n, '2099-02-11T12:00:00Z');

    const families = await own.as((tx) => listDebtorFamilies(tx, own.orgId, {}, { today: '2099-02-12' }));
    expect(families.families).toMatchObject([{ accountId, monthsOwed: 0, overdueCents: 1_000n }]);
    expect(await own.as((tx) => listDebtorFamilies(tx, own.orgId, { minMonthsOwed: 1 }, { today: '2099-02-12' })))
      .toMatchObject({ total: 0 });

    const home = await own.as((tx) => getClubHome(tx, own.orgId, { today: '2099-02-12' }));
    expect(home.collection).toMatchObject({
      collectedCents: 0n, missingThisMonthCents: 0n, missingPreviousMonthsCents: 1_000n, lateFeesMissingThisMonthCents: 0n,
    });
    expect((await own.as((tx) => getClubHome(tx, own.orgId, { today: '2099-01-25' }))).collection)
      .toMatchObject({ collectedCents: 10_000n, lateFeesMissingThisMonthCents: 1_000n, missingThisMonthCents: 0n, otherMissingThisMonthCents: 0n });

    // Cuota por cuenta: el recargo va con su cuota en «De la cuenta», en su mes.
    const libreta = await own.as((tx) => getAccountLibreta(tx, own.orgId, accountId, { year: 2099, today: '2099-02-12' }));
    expect(libreta.accountLine!.months[0]).toMatchObject({
      state: 'PAID', netCents: 10_000n, lateFee: { netCents: 1_000n, remainingCents: 1_000n, state: 'DUE', overdue: true },
    });
    expect(libreta.accountLine!.months[1]!.lateFee).toBeNull();
    expect(libreta.accountLine!.totals).toMatchObject({ debtCents: 1_000n, lateFeeDebtCents: 1_000n });
    expect(libreta.otherYears.debtCents).toBe(0n);
    expect(libreta.totals.debtCents).toBe(1_000n);
    expect((await own.as((tx) => getPersonLibreta(tx, own.orgId, personId, { year: 2099, today: '2099-02-12' }))).totals.debtCents).toBe(0n);
  });

  it('el recargo de la cuota de un integrante es del integrante, no de «la cuenta», y sigue el período aunque venza en otro mes', T, async () => {
    const own = await club('Recargo por integrante');
    await rules(own, percent(1000));
    const { accountId, personId } = await member(own, 'Propio');
    // La cuota de enero vence en febrero.
    const period = await own.as((tx) => createBillingPeriod(tx, own.orgId, { year: 2099, month: 1, dueDate: date('2099-02-05') }));
    await own.as((tx) => issueDisciplineFees(tx, own.orgId, period.id, null, own.userId));
    await run(own, '2099-02-20');
    expect(await fees(accountId)).toMatchObject([{ personId, amountCents: 3_100n }]);

    const [family] = (await own.as((tx) => listDebtorFamilies(tx, own.orgId, {}, { today: '2099-02-20' }))).families;
    expect(family).toMatchObject({ accountTira: null, monthsOwed: 1 });
    const libreta = await own.as((tx) => getAccountLibreta(tx, own.orgId, accountId, { year: 2099, today: '2099-02-20' }));
    expect(libreta.accountLine).toBeNull();
    expect(libreta.people[0]!.lines[0]!.months[0]).toMatchObject({ remainingCents: 31_000n, lateFee: { remainingCents: 3_100n } });
    expect(libreta.otherYears).toMatchObject({ debtCents: 0n, lateFeeDebtCents: 0n });
    // Al año siguiente, lo de este año es «De otros años»: la deuda es la misma y se sabe cuánto es recargo.
    const next = { year: 2100, today: '2100-01-02' };
    for (const later of [
      await own.as((tx) => getAccountLibreta(tx, own.orgId, accountId, next)),
      await own.as((tx) => getPersonLibreta(tx, own.orgId, personId, next)),
    ]) {
      expect(later.otherYears).toEqual({ debtCents: 34_100n, overdueCents: 34_100n, lateFeeDebtCents: 3_100n });
      expect(later.totals).toEqual({ debtCents: 34_100n, overdueCents: 34_100n });
    }
    // Los dos números de Inicio son del período de la cuota: en enero están los dos y en febrero ninguno.
    const collection = async (today: string) => (await own.as((tx) => getClubHome(tx, own.orgId, { today }))).collection;
    expect(await collection('2099-01-25')).toMatchObject({ missingThisMonthCents: 31_000n, lateFeesMissingThisMonthCents: 3_100n, otherMissingThisMonthCents: 0n });
    expect(await collection('2099-02-20')).toMatchObject({
      missingThisMonthCents: 0n, lateFeesMissingThisMonthCents: 0n, otherMissingThisMonthCents: 0n, missingPreviousMonthsCents: 34_100n,
    });
  });

  it('transferencia identificada tarde: queda a revisar y, anulada ya pagada, la plata va a la próxima cuota', T, async () => {
    const own = await club('Recargo a revisar');
    await rules(own, percent(1000));
    const { accountId } = await member(own, 'Tarde');
    const feeId = await fee(own, accountId, 6);
    await run(own, '2099-06-15');
    const [lateFee] = await fees(accountId);
    await pay(own, accountId, 1_000n, '2099-06-16T12:00:00Z'); // paga algo después, antes de que identifiquen la transferencia
    await pay(own, accountId, 10_000n, '2099-06-09T12:00:00Z');
    expect(await review(own)).toMatchObject({
      count: 1, items: [{ chargeId: lateFee!.id, sourceChargeId: feeId, amountCents: 1_000n, paidCents: 1_000n, outstandingCents: 0n }],
    });
    expect((await getHomeWithReview(own.as, own.orgId, { today: '2099-06-20' })).tasks.lateFeesToReview).toBe(1);

    const result = await own.as((tx) => adjustCharge(tx, own.orgId, lateFee!.id, { type: 'VOID', reason: 'Pagó en término' }, own.userId));
    expect(result).toMatchObject({ amountCents: 1_000n, releasedCents: 1_000n });
    expect((await review(own)).count).toBe(0);
    let view = await statement(own, accountId, '2099-06-20');
    expect(view.totals).toMatchObject({ debtCents: 0n, creditCents: 1_000n });
    expect(view.charges.find((x) => x.id === lateFee!.id)).toMatchObject({ status: 'VOIDED', paidCents: 0n });
    expect(view.charges.find((x) => x.id === lateFee!.id)!.adjustments[0]!.reason).toContain('queda para la próxima cuota');
    await fee(own, accountId, 7);
    view = await statement(own, accountId, '2099-07-01');
    expect(view.totals).toMatchObject({ debtCents: 9_000n, creditCents: 0n });
    await expect(own.as((tx) => adjustCharge(tx, own.orgId, lateFee!.id, { type: 'VOID', reason: 'Otra vez' }, own.userId)))
      .rejects.toThrow(/no tiene saldo/);
    // La base no deja desaplicar una cuota que no pagó un adelanto.
    const applied = await db.paymentAllocation.findFirstOrThrow({ where: { chargeId: feeId } });
    await expect(own.as((tx) => tx.paymentAllocation.create({
      data: { organizationId: own.orgId, paymentId: applied.paymentId, chargeId: feeId, amountCents: -1n },
    }))).rejects.toThrow(/adelanto/);
  });

  it('pagos cargados en otro orden y corrección de un pago también quedan a revisar', T, async () => {
    const own = await club('Recargo otro orden');
    await rules(own, percent(1000));
    const { accountId } = await member(own, 'Orden');
    await fee(own, accountId, 6);
    await run(own, '2099-06-15');
    await fee(own, accountId, 7);
    await pay(own, accountId, 10_000n, '2099-07-02T12:00:00Z'); // cubre junio: se cargó primero
    expect((await review(own)).count).toBe(0);
    await pay(own, accountId, 10_000n, '2099-06-09T12:00:00Z');
    expect((await review(own)).count).toBe(1);

    const other = await member(own, 'Corrige');
    await fee(own, other.accountId, 8);
    const { payment } = await pay(own, other.accountId, 10_000n, '2099-08-05T12:00:00Z');
    await own.as((tx) => reverseManualPayment(tx, own.orgId, other.accountId, payment.id, own.userId, 'Referencia mal'));
    await run(own, '2099-08-20');
    await pay(own, other.accountId, 10_000n, '2099-08-05T12:00:00Z');
    expect((await review(own)).items.map((i) => i.accountId)).toContain(other.accountId);
  });

  it('lo adelantado para otro mes no cuenta como plata que alcanzaba para la cuota atrasada', T, async () => {
    const { accountId } = await member(c, 'Adelanta');
    const payment = await db.payment.create({
      data: { organizationId: c.orgId, accountId, amountCents: 10_000n, method: 'CASH', paidAt: new Date('2099-06-09T12:00:00Z') },
    });
    await db.paymentAdvance.create({
      data: { organizationId: c.orgId, paymentId: payment.id, accountId, year: 2099, month: 7, amountCents: 10_000n },
    });
    await fee(c, accountId, 6);
    await run(c, '2099-06-15');
    await pay(c, accountId, 10_000n, '2099-06-16T12:00:00Z');
    expect((await review()).items.filter((i) => i.accountId === accountId)).toEqual([]);
  });

  it('la plata que ya justifica un recargo no cuenta para otro de la misma cuenta', T, async () => {
    const own = await club('Recargo de hermanos');
    await rules(own, percent(1000));
    const { accountId } = await member(own, 'Hermana');
    // Dos cuotas con el mismo vencimiento (una cuenta lleva una por período).
    for (const month of [5, 6]) {
      await own.as(async (tx) => {
        const period = await createBillingPeriod(tx, own.orgId, { year: 2099, month, dueDate: date('2099-06-10') });
        await issueBillingPeriod(tx, own.orgId, period.id, [{ accountId, amountCents: 10_000n, concept: `Cuota ${month}` }], own.userId);
      });
    }
    await run(own, '2099-06-15');
    await pay(own, accountId, 10_000n, '2099-06-16T12:00:00Z'); // tarde: cubre la cuota A
    await pay(own, accountId, 10_000n, '2099-06-05T12:00:00Z'); // en término, identificada después: va a la B
    const lateCuota = await db.paymentAllocation.findFirstOrThrow({
      where: { charge: { accountId }, payment: { paidAt: new Date('2099-06-05T12:00:00Z') } },
    });
    const first = await review(own);
    expect(first.items.map((i) => i.sourceChargeId)).toEqual([lateCuota.chargeId]);
    const flags = (await statement(own, accountId, '2099-06-20')).charges.filter((x) => x.lateFee);
    expect(flags.filter((x) => x.lateFee!.sourcePaidInTime)).toHaveLength(1);
    // Anular ese recargo no pasa la marca al de la otra cuota.
    await own.as((tx) => adjustCharge(tx, own.orgId, first.items[0]!.chargeId, { type: 'VOID', reason: 'Pagó en término' }, own.userId));
    expect((await review(own)).count).toBe(0);
  });

  it('dejar el recargo lo saca de la lista sin tocar plata, y vuelve solo si entra otro pago que lo justifique', T, async () => {
    const own = await club('Recargo que se deja');
    await rules(own, percent(1000));
    const { accountId } = await member(own, 'Deja');
    await fee(own, accountId, 6);
    await run(own, '2099-06-15');
    await pay(own, accountId, 10_000n, '2099-06-05T12:00:00Z');
    const [item] = (await review(own)).items;
    const before = (await statement(own, accountId, '2099-06-20')).totals;
    const keep = () => own.as((tx) => keepLateFee(tx, own.orgId, item!.chargeId, own.userId, 'Aviso tardío'));
    await keep();
    await keep(); // Repetirlo no suma nada.
    expect((await review(own)).count).toBe(0);
    expect((await statement(own, accountId, '2099-06-20')).totals).toEqual(before);
    expect(await db.lateFeeDismissal.count({ where: { chargeId: item!.chargeId } })).toBe(1);
    expect(await db.auditLog.count({ where: { entityId: item!.chargeId, action: 'late-fee-keep' } })).toBe(1);
    // Un pago que no tiene que ver (posterior a la fecha del recargo) no lo trae de vuelta.
    await pay(own, accountId, 1_000n, '2099-06-18T12:00:00Z');
    expect((await review(own)).count).toBe(0);
    await pay(own, accountId, 10_000n, '2099-06-06T12:00:00Z');
    expect((await review(own)).items.map((i) => i.chargeId)).toEqual([item!.chargeId]);
    // Otro club no lo puede dejar ni ver la decisión.
    const other = await club('Ajeno');
    await expect(other.as((tx) => keepLateFee(tx, other.orgId, item!.chargeId, other.userId, null)))
      .rejects.toMatchObject({ status: 404 });
    expect(await other.as((tx) => tx.lateFeeDismissal.count())).toBe(0);
    expect(await other.as((tx) => tx.paymentRequest.count())).toBe(0);
  });

  it('lo pagado a otro cargo elegido no cuenta para la cuota que se pagó tarde', T, async () => {
    const own = await club('Recargo con elegido');
    await rules(own, percent(1000));
    const { accountId } = await member(own, 'Elige');
    await fee(own, accountId, 6);
    const extra = await own.as((tx) => createCharge(tx, own.orgId, {
      accountId, type: 'EXTRAORDINARY', concept: 'Rifa', amountCents: 10_000n, dueDate: date('2099-06-30'),
    }, own.userId));
    await own.as((tx) => recordManualPayment(tx, own.orgId, {
      accountId, amountCents: 10_000n, method: 'CASH', paidAt: new Date('2099-06-05T12:00:00Z'), externalReference: null,
      notes: null, chargeId: extra.id,
    }, own.userId));
    await run(own, '2099-06-15');
    await pay(own, accountId, 10_000n, '2099-06-16T12:00:00Z');
    expect((await review(own)).count).toBe(0);
    expect((await statement(own, accountId, '2099-06-20')).charges.find((x) => x.lateFee)!.lateFee!.sourcePaidInTime).toBe(false);
  });

  /** Una transacción del club que anota los bloques `withHashJoins` abiertos y el plan al correr el conteo. */
  const spying = (seen: { open: number[]; plans: string[]; fail?: boolean }) =>
    <T>(fn: (tx: TenantTransaction) => Promise<T>) => c.as((tx) => {
      let depth = 0;
      return fn(new Proxy(tx, {
        get(target, property) {
          if (property === '$executeRaw') {
            return (strings: TemplateStringsArray, ...values: unknown[]) => {
              if (strings.join('').includes("set_config('enable_nestloop'")) depth += strings.join('').includes("'off'") ? 1 : -1;
              return target.$executeRaw(strings, ...values);
            };
          }
          if (property !== '$queryRaw') return Reflect.get(target, property) as unknown;
          return async (strings: TemplateStringsArray, ...values: unknown[]) => {
            if (strings.join('').includes('late-fee-review')) {
              if (seen.fail) throw new Error('corte');
              seen.open.push(depth);
              const query = Prisma.sql(strings, ...values);
              const plan = await target.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN ${query.text}`, ...query.values);
              seen.plans.push(plan.map((row) => row['QUERY PLAN']).join('\n'));
            }
            return target.$queryRaw(strings, ...values);
          };
        },
      }));
    });

  it('el conteo de recargos a revisar: en su transacción y sin subconsultas por fila', T, async () => {
    // Sin medir tiempos: se mira cuántos bloques `withHashJoins` hay abiertos al correr la consulta y su plan.
    const seen = { open: [] as number[], plans: [] as string[] };
    await getHomeWithReview(spying(seen), c.orgId, { today: '2099-09-21' });
    expect(seen.open).toEqual([1]);
    expect(seen.plans[0]).toContain('CTE');
    expect(seen.plans[0]).not.toContain('SubPlan');
  });

  it('si el conteo falla, el Inicio sale igual y la tarjeta queda sin número', T, async () => {
    const home = await getHomeWithReview(spying({ open: [], plans: [], fail: true }), c.orgId, { today: '2099-09-21' });
    expect(home.tasks.lateFeesToReview).toBeNull();
    expect(home.tasks.debtorFamilies).toBeGreaterThanOrEqual(0);
  });

  it('cuota bonificada y sin pagos: no «pagó en término»', T, async () => {
    const { accountId } = await member(c, 'Bonif');
    const id = await fee(c, accountId, 9);
    await run(c, '2099-09-20');
    await c.as((tx) => adjustCharge(tx, c.orgId, id, { type: 'DISCOUNT', amountCents: 10_000n, reason: 'Beca' }, c.userId));
    const view = await statement(c, accountId, '2099-09-21');
    expect(view.charges.find((x) => x.lateFee)!.lateFee!.sourcePaidInTime).toBe(false);
    expect((await review()).items.filter((i) => i.accountId === accountId)).toEqual([]);
  });

  it('emitir las que faltan a la vez que corren los recargos no se traba', T, async () => {
    const own = await club('Recargo y emisión');
    await rules(own, percent(1000));
    const world = await own.as(async (tx) => {
      const futbol = (await createDiscipline(tx, own.orgId, 'Fútbol', own.userId)).id;
      const liga = (await createLeague(tx, own.orgId, futbol, 'Liga', own.userId)).id;
      await setDisciplinePrice(tx, own.orgId, { categoryId: own.category, disciplineId: futbol, amountCents: 5_000n, validFrom: date('2000-01-01') }, own.userId);
      const period = (await createBillingPeriod(tx, own.orgId, { year: 2099, month: 3, dueDate: date('2099-03-10') })).id;
      return { futbol, liga, period };
    });
    const join = async (personId: string) => own.as((tx) =>
      enroll(tx, own.orgId, personId, { disciplineId: world.futbol, leagueId: world.liga, startedOn: date('2099-01-01') }, own.userId));
    const first = await member(own, 'Primero');
    await join(first.personId);
    const emit = () => own.as((tx) => issueDisciplineFees(tx, own.orgId, world.period, null, own.userId));
    await emit();
    const sibling = await own.as(async (tx) => (await addPerson(tx, own.orgId, first.accountId, {
      firstName: 'Segundo', lastName: 'Regla', dni: testDni(), categoryId: own.category, joinedOn: date('2090-01-01'), birthDate: date('2085-05-05'),
    }, own.userId)).id);
    await join(sibling);

    let emission: Promise<unknown> | undefined;
    await own.as(async (tx) => {
      // Como el trabajo de recargos: primero el lock de la cuenta, después el cargo que referencia el período.
      await lockAccount(tx, first.accountId);
      emission = emit();
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      expect((await applyLateFees(tx, own.orgId, '2099-03-20')).createdCount).toBeGreaterThan(0);
    });
    await emission;
    const issued = await db.charge.count({ where: { accountId: first.accountId, type: 'FEE', personId: sibling } });
    expect(issued).toBeGreaterThan(0);

    const debtors = await own.as((tx) => listDebtors(tx, own.orgId, {}, '2099-03-20'));
    expect(debtors.total).toBeGreaterThan(0);
    const libreta = await own.as((tx) => getAccountLibreta(tx, own.orgId, first.accountId, { year: 2099, today: '2099-03-20' }));
    const person = libreta.people.find((p) => p.personId === first.personId)!;
    expect(person.lines.flatMap((l) => l.months).filter((m) => m.lateFee).map((m) => m.month)).toContain(3);
    expect(libreta.accountLine).toBeNull();
  });
});

describe('alta a mitad de mes en la emisión', () => {
  const march = (c: Club) =>
    c.as(async (tx) => (await createBillingPeriod(tx, c.orgId, { year: 2099, month: 3, dueDate: date('2099-03-10') })).id);

  it('por cuenta: proporcional y desde el mes siguiente; reemitir no duplica ni cambia lo emitido', T, async () => {
    const c = await club('Alta por cuenta');
    const period = await march(c);
    await member(c, 'Vieja');
    const nueva = await member(c, 'Nueva', '2099-03-22');
    expect(await c.as((tx) => previewFees(tx, c.orgId, period))).toMatchObject({ totalCents: 62_000n, deferredCount: 0 });
    await rules(c, { joinProration: 'PRORATED' });
    const preview = await c.as((tx) => previewFees(tx, c.orgId, period));
    expect(preview.totalCents).toBe(41_000n);
    expect(preview.items.find((i) => i.accountId === nueva.accountId)).toMatchObject({
      amountCents: 10_000n, concept: 'Cuota 03/2099 (Nueva: 10 de 31 días)',
    });
    await c.as((tx) => issueBillingPeriod(tx, c.orgId, period, preview.items, c.userId));
    await rules(c, { joinProration: 'NEXT_MONTH' });
    expect(await c.as((tx) => previewFees(tx, c.orgId, period))).toMatchObject({ items: [], alreadyIssuedCount: 2 });
    const later = await member(c, 'Tarde', '2099-03-31');
    expect(await c.as((tx) => previewFees(tx, c.orgId, period))).toMatchObject({ items: [], deferredCount: 1 });
    expect(await db.charge.count({ where: { accountId: later.accountId } })).toBe(0);
    expect((await db.charge.findMany({ where: { accountId: nueva.accountId } })).map((x) => x.amountCents)).toEqual([10_000n]);
  });

  it('por disciplina: descuentos sobre el proporcional y una reinscripción en el mes no es un alta nueva', T, async () => {
    const c = await club('Alta por disciplina');
    const period = await march(c);
    const world = await c.as(async (tx) => {
      const futbol = (await createDiscipline(tx, c.orgId, 'Fútbol', c.userId)).id;
      const liga = (await createLeague(tx, c.orgId, futbol, 'Liga', c.userId)).id;
      const season = (await createSeason(tx, c.orgId, { year: 2099 }, c.userId)).id;
      await addEquivalence(tx, c.orgId, liga, season, { name: 'Sub', birthYearFrom: 2085, birthYearTo: 2085 }, c.userId);
      await confirmEquivalences(tx, c.orgId, liga, season, c.userId);
      await setDisciplinePrice(tx, c.orgId, { categoryId: c.category, disciplineId: futbol, amountCents: 62_000n, validFrom: date('2000-01-01') }, c.userId);
      return { futbol, liga };
    });
    const enrollIn = (personId: string, startedOn: string) => c.as((tx) =>
      enroll(tx, c.orgId, personId, { disciplineId: world.futbol, leagueId: world.liga, startedOn: date(startedOn) }, c.userId));
    const nueva = await member(c, 'Nueva', '2099-03-22');
    await enrollIn(nueva.personId, '2099-03-22');
    const vuelve = await member(c, 'Vuelve');
    const first = await enrollIn(vuelve.personId, '2099-01-01');
    await c.as((tx) => endEnrollment(tx, c.orgId, first.id, date('2099-03-05'), c.userId));
    await enrollIn(vuelve.personId, '2099-03-20');
    await c.as((tx) => grantScholarship(tx, c.orgId, nueva.personId, {
      disciplineId: world.futbol, valueType: 'FIXED', fixedCents: 25_000n, validFrom: date('2099-01-01'), reason: 'Fija',
    }, c.userId));

    await rules(c, { joinProration: 'PRORATED' });
    const plan = await c.as((tx) => planDisciplineFees(tx, c.orgId, period));
    const of = (personId: string) => plan.items.filter((i) => i.personId === personId).map((i) => [i.amountCents, i.netCents]);
    expect(of(nueva.personId)).toEqual(expect.arrayContaining([[10_000n, 10_000n], [20_000n, 0n]]));
    expect(of(vuelve.personId)).toEqual(expect.arrayContaining([[31_000n, 31_000n], [62_000n, 62_000n]]));

    await rules(c, { joinProration: 'NEXT_MONTH' });
    expect(await c.as((tx) => planDisciplineFees(tx, c.orgId, period))).toMatchObject({ deferredCount: 2, totalCents: 93_000n });
    await rules(c, { joinProration: 'PRORATED' });
    const issued = await c.as((tx) => issueDisciplineFees(tx, c.orgId, period, plan.totalCents, c.userId));
    expect(issued.createdCount).toBe(4);
    await rules(c, { joinProration: 'FULL_MONTH' });
    expect((await c.as((tx) => issueDisciplineFees(tx, c.orgId, period, 0n, c.userId))).createdCount).toBe(0);
  });
});

describe('API de reglas de cobro', () => {
  let app: Express;
  let owner: TestUser;
  let orgId: string;

  beforeAll(async () => {
    const tokens = await createTokens();
    app = createApp({ auth: { runtimeClient: runtime, keys: tokens.keys } });
    owner = await createUser(tokens, 'reglas');
    authUsers.push(owner.authUserId);
    const org = await db.organization.create({ data: { name: 'API reglas', slug: `rules-${randomUUID().slice(0, 12)}` } });
    orgId = org.id;
    orgs.push(orgId);
    const user = await db.user.create({ data: { authUserId: owner.authUserId, email: owner.email } });
    await db.organizationMembership.create({ data: { organizationId: orgId, userId: user.id, role: 'OWNER' } });
  }, 60_000);

  it('valores por defecto, guardado, validación y auditoría', T, async () => {
    const api = apiAs(app, owner, orgId);
    expect((await api.get('/collection-rules')).body).toEqual({
      lateFee: { enabled: false, type: null, fixedCents: null, percentBp: null, daysAfterDue: null, enabledOn: null },
      joinProration: 'FULL_MONTH',
      freezeAdvancePrice: true,
      autoIssue: { enabled: true, day: 1 },
      pendingAdvances: { keepPrice: 0, payDifference: 0, months: [] },
      transfersEnabled: false,
    });
    expect((await api.put('/collection-rules', {})).status).toBe(400);
    expect((await api.put('/collection-rules', { lateFee: { enabled: true, type: 'PERCENT', daysAfterDue: 5 } })).status).toBe(400);
    const saved = await api.put('/collection-rules', { lateFee: { enabled: true, type: 'FIXED', fixedCents: 150_000, daysAfterDue: 3 } });
    expect(saved.status).toBe(200);
    expect(saved.body.lateFee).toMatchObject({ enabled: true, type: 'FIXED', fixedCents: 150_000, daysAfterDue: 3 });
    const prorated = await api.put('/collection-rules', { joinProration: 'PRORATED' });
    expect(prorated.body).toMatchObject({ joinProration: 'PRORATED', lateFee: { enabled: true, fixedCents: 150_000 } });
    expect(await db.auditLog.count({ where: { organizationId: orgId, entity: 'collection_rules' } })).toBe(2);
  });
});
