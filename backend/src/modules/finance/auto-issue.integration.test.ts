import { randomBytes, randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import type { Services } from '../../config/services';
import { createCrypto } from '../../infrastructure/crypto/crypto';
import { MERCADO_PAGO } from '../../infrastructure/payments/info';
import type { PaymentProvider } from '../../infrastructure/payments/provider';
import { startAccountCheckout } from '../payments/checkout.service';
import { applyProviderPayment } from '../payments/sync.service';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { drainJobs, enqueueAutoIssues } from '../../infrastructure/jobs/queue';
import { createJobHandlers } from '../../jobs';
import { parseDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { adminClient, apiAs, createTokens, createUser, deleteOrganizations, runtimeClient, type TestUser } from '../../testing/helpers';
import { recordManualPayment } from '../payments/payments.service';
import { addPerson, createAccount, createCategory, setPrice } from '../people/people.service';
import { enroll } from '../sports/enrollments.service';
import { addEquivalence, confirmEquivalences, createDiscipline, createLeague, createSeason } from '../sports/sports.service';
import type { AdvanceSlot } from './advances';
import { autoIssue } from './auto-issue.service';
import { billingModeOf } from './discipline-billing.service';
import { adjustCharge } from './fees.service';
import { grantScholarship, setDisciplinePrice } from './pricing.service';
import { getAccountStatement } from './ledger.service';

/** Emisión automática contra Postgres real. */
const db = adminClient();
const runtime = runtimeClient();
const date = (value: string) => parseDateOnly(value, 'fecha');
const [year, currentMonth] = todayInArgentina().split('-').map(Number) as [number, number];
const orgs: string[] = [];
const authUsers: string[] = [];
const T = { timeout: 60_000 };
const PRICE = 10_000n;

const payments: PaymentProvider = {
  ...MERCADO_PAGO,
  capabilities: { notifications: true, reconciliation: true },
  refreshBeforeMs: 60_000,
  authorizationUrl: () => '',
  exchangeCode: async () => { throw new Error('no se usa'); },
  refresh: async () => { throw new Error('no se usa'); },
  createCheckout: async (_token, { intentId }) => ({ id: intentId, url: `https://mp.test/${intentId}` }),
  getPayment: async () => null,
  listPayments: async () => [],
  readNotification: () => ({ kind: 'forged' }),
};
const crypto = createCrypto(randomBytes(32).toString('base64'))!;
const services: Services = { client: runtime, crypto, payments, ai: null, frontendUrl: 'https://miclub.test', wakeWorker: () => undefined };

let app: Express;
let tokens: Awaited<ReturnType<typeof createTokens>>;

/** El club ya emitió alguna vez (hace años): desde ahí las cuotas salen solas. */
const issuedOnce = (organizationId: string) => db.billingPeriod.create({
  data: { organizationId, year: 2001, month: 1, dueDate: date('2001-01-10'), status: 'ISSUED', issuedAt: date('2001-01-01') },
});

async function club(issuedBefore = true) {
  const org = await db.organization.create({ data: { name: 'Emisión', slug: `auto-${randomUUID().slice(0, 12)}` } });
  orgs.push(org.id);
  const owner: TestUser = await createUser(tokens, 'duena');
  authUsers.push(owner.authUserId);
  const user = await db.user.create({ data: { authUserId: owner.authUserId, email: owner.email } });
  await db.organizationMembership.create({ data: { organizationId: org.id, userId: user.id, role: 'OWNER' } });
  const as = <R>(fn: (tx: TenantTransaction) => Promise<R>) => withTenant(org.id, fn, runtime, { timeoutMs: 60_000 });
  const category = (await as((tx) => createCategory(tx, org.id, { name: 'Activo', amountCents: PRICE, validFrom: date('2000-01-01') }, user.id))).id;
  if (issuedBefore) await issuedOnce(org.id);
  return { orgId: org.id, userId: user.id, as, category, api: apiAs(app, owner, org.id) };
}
type Club = Awaited<ReturnType<typeof club>>;

let dni = 45_000_000;
const member = (c: Club) =>
  c.as(async (tx) => {
    dni += 1;
    const account = await createAccount(tx, c.orgId, {
      people: [{ firstName: 'Ana', lastName: 'Adelanta', categoryId: c.category, dni: String(dni), joinedOn: date('2000-01-01') }],
    }, c.userId);
    return { accountId: account.id, personId: (await tx.person.findFirstOrThrow({ where: { accountId: account.id } })).id };
  });

const slot = (month: number): AdvanceSlot => ({ year, month, personId: null, disciplineId: null });

const pay = (c: Club, accountId: string, amountCents: bigint, advance?: AdvanceSlot[], requestId?: string) =>
  c.as((tx) => recordManualPayment(tx, c.orgId, {
    accountId, amountCents, method: 'CASH', paidAt: null, externalReference: null, notes: null,
    ...(advance ? { advance } : {}), ...(requestId ? { requestId } : {}),
  }, c.userId));

const statement = (c: Club, accountId: string) => c.as((tx) => getAccountStatement(tx, c.orgId, accountId));

const newPrice = (c: Club, amountCents: bigint) =>
  c.as((tx) => setPrice(tx, c.orgId, c.category, amountCents, date(`${year}-01-01`), c.userId));

const at = (iso: string) => new Date(iso);
/** Mediodía en Argentina. */
const noon = (day: string) => at(`${day}T15:00:00Z`);
const run = (c: Club, now: Date, batch?: number) => autoIssue(runtime, c.orgId, now, batch);
const fees = async (c: Club) => (await db.charge.findMany({
  where: { organizationId: c.orgId, type: 'FEE' }, include: { billingPeriod: true },
})).map((x) => ({
  account: x.accountId, month: `${x.billingPeriod!.year}-${x.billingPeriod!.month}`, cents: x.amountCents,
  due: x.dueDate.toISOString().slice(0, 10), by: x.createdByUserId,
}));
const periods = (c: Club) => db.billingPeriod.count({ where: { organizationId: c.orgId, year: { gt: 2001 } } });
const settings = (c: Club, enabled: boolean, day = 1) =>
  c.api.put('/collection-rules', { autoIssue: { enabled, day } }).expect(200);

beforeAll(async () => {
  tokens = await createTokens();
  app = createApp({ auth: { runtimeClient: runtime, keys: tokens.keys } });
});

afterAll(async () => {
  await deleteOrganizations(db, orgs);
  await db.user.deleteMany({ where: { authUserId: { in: authUsers } } });
  await Promise.all([db.$disconnect(), runtime.$disconnect()]);
});

describe('emisión automática de cuotas', () => {
  it('viene encendida desde el día 1, cambia de mes a la medianoche argentina y no emite meses pasados', T, async () => {
    const c = await club();
    await member(c);
    expect((await c.api.get('/collection-rules').expect(200)).body.autoIssue).toEqual({ enabled: true, day: 1 });

    // 23:00 del 31 de diciembre en Argentina, ya 2030 en UTC.
    await run(c, at('2030-01-01T02:00:00Z'));
    expect(await fees(c)).toMatchObject([{ month: '2029-12', cents: PRICE, by: null }]);
    await run(c, at('2030-01-01T03:00:00Z'));
    // El proceso estuvo caído hasta marzo: febrero no se emite.
    await run(c, noon('2030-03-15'));
    await run(c, noon('2030-03-15'));
    expect((await fees(c)).map((f) => f.month).sort()).toEqual(['2029-12', '2030-1', '2030-3']);
    // El vencimiento de marzo (el 10) ya pasó: no nace vencida.
    expect((await fees(c)).find((f) => f.month === '2030-3')!.due).toBe('2030-03-22');
    expect((await fees(c)).find((f) => f.month === '2030-1')!.due).toBe('2030-01-10');
    const audits = await db.auditLog.findMany({ where: { organizationId: c.orgId, entity: 'billing_period' } });
    expect(audits.length).toBeGreaterThan(0);
    expect(audits.every((a) => a.userId === null)).toBe(true);
  });

  it('un club que nunca emitió no recibe nada solo, hasta que alguien confirma la primera', T, async () => {
    const c = await club(false);
    await member(c);
    await run(c, new Date());
    expect([await periods(c), (await fees(c)).length, await db.auditLog.count({ where: { organizationId: c.orgId, entity: 'billing_period' } })]).toEqual([0, 0, 0]);
    expect((await c.api.get('/billing-periods/auto').expect(200)).body)
      .toMatchObject({ enabled: true, started: false, nextDate: null, month: { pendingCount: 0 } });
    // Preparar el mes sin emitirlo tampoco la habilita.
    const month = todayInArgentina().slice(0, 7);
    const period = (await c.api.post('/billing-periods', { year, month: currentMonth, dueDate: `${month}-10` }).expect(201)).body;
    await run(c, new Date());
    expect(await fees(c)).toHaveLength(0);
    await c.api.post(`/billing-periods/${period.id}/issue`, { expectedTotalCents: Number(PRICE) }).expect(200);
    await member(c);
    expect((await c.api.get('/billing-periods/auto').expect(200)).body)
      .toMatchObject({ started: true, nextDate: `${month}-01`, month: { pendingCount: 1 } });
    await run(c, new Date());
    expect(await fees(c)).toHaveLength(2);
    const after = (await c.api.get('/billing-periods/auto').expect(200)).body;
    expect(after.month.pendingCount).toBe(0);
    expect(after.nextDate > `${month}-31`).toBe(true);
  });

  it('la pasada de cada hora no vuelve a cobrar lo anulado, lo becado ni por cambios después de emitir', T, async () => {
    const c = await club();
    const [voided, inactive, suspended, scholar, changed] =
      [await member(c), await member(c), await member(c), await member(c), await member(c)];
    const { discipline } = await c.as(async (tx) => {
      const disciplineId = (await createDiscipline(tx, c.orgId, 'Vóley', c.userId)).id;
      const leagueId = (await createLeague(tx, c.orgId, disciplineId, 'Liga', c.userId)).id;
      const season = (await createSeason(tx, c.orgId, { year }, c.userId)).id;
      await addEquivalence(tx, c.orgId, leagueId, season, { name: 'Sub', birthYearFrom: year - 12, birthYearTo: year - 12 }, c.userId);
      await confirmEquivalences(tx, c.orgId, leagueId, season, c.userId);
      await setDisciplinePrice(tx, c.orgId, { categoryId: c.category, disciplineId, amountCents: 6_000n, validFrom: date('2000-01-01') }, c.userId);
      await tx.person.update({ where: { id: scholar.personId, organizationId: c.orgId }, data: { birthDate: date(`${year - 12}-05-05`) } });
      await enroll(tx, c.orgId, scholar.personId, { disciplineId, leagueId, startedOn: date('2000-01-01') }, c.userId);
      await grantScholarship(tx, c.orgId, scholar.personId, {
        disciplineId, valueType: 'PERCENT', percentBp: 10_000, validFrom: date('2000-01-01'), reason: 'Beca completa',
      }, c.userId);
      return { discipline: disciplineId };
    });
    await db.person.update({ where: { id: inactive.personId }, data: { status: 'INACTIVE' } });
    await db.person.update({ where: { id: suspended.personId }, data: { status: 'SUSPENDED' } });
    await run(c, new Date());
    // Las tres sociales que corresponden, más la social y la disciplina (becada) de quien tiene beca.
    const issued = await fees(c);
    expect(issued).toHaveLength(4);
    const fee = await db.charge.findFirstOrThrow({ where: { organizationId: c.orgId, personId: voided.personId } });
    await c.as((tx) => adjustCharge(tx, c.orgId, fee.id, { type: 'VOID', reason: 'No corresponde' }, c.userId));
    const other = (await c.as((tx) => createCategory(tx, c.orgId, { name: 'Cadete', amountCents: 7_000n }, c.userId))).id;
    await db.person.update({ where: { id: changed.personId }, data: { categoryId: other } });
    await newPrice(c, 12_000n);
    await c.as((tx) => setDisciplinePrice(tx, c.orgId, { categoryId: c.category, disciplineId: discipline, amountCents: 9_000n, validFrom: date(`${year}-01-01`) }, c.userId));
    await run(c, new Date());
    await run(c, new Date());
    expect(await fees(c)).toHaveLength(4);
    expect(await db.chargeAdjustment.count({ where: { organizationId: c.orgId } })).toBe(2);
    expect((await statement(c, voided.accountId)).totals.debtCents).toBe(0n);
    expect((await statement(c, scholar.accountId)).totals.debtCents).toBe(PRICE);

    // La base acepta un descuento sin persona solo sobre una cuota que salió sola.
    await c.api.post(`/accounts/${scholar.accountId}/charges`, { type: 'EXTRAORDINARY', concept: 'Rifa', amountCents: 1_000, dueDate: '2030-01-10' }).expect(201);
    const raffle = await db.charge.findFirstOrThrow({ where: { organizationId: c.orgId, type: 'EXTRAORDINARY' } });
    const { id: scholarshipId } = await db.scholarship.findFirstOrThrow({ where: { organizationId: c.orgId } });
    await expect(c.as((tx) => tx.chargeAdjustment.create({
      data: { organizationId: c.orgId, chargeId: raffle.id, type: 'DISCOUNT', kind: 'SCHOLARSHIP', scholarshipId, amountCents: 500n, reason: 'x', userId: null },
    }))).rejects.toThrow(/permiso/);
  });

  it('con dos tandas, el precio se corta al salir la cuota de cada uno', T, async () => {
    const c = await club();
    const two = [await member(c), await member(c)];
    await db.paymentIntegration.create({
      data: {
        organizationId: c.orgId, providerUserId: `mp-${randomUUID()}`, accessTokenEnc: crypto.encrypt('ACCESS', c.orgId),
        tokenExpiresAt: new Date(Date.now() + 180 * 86400_000), connectedByUserId: c.userId,
      },
    });
    const intents: { id: string; accountId: string | null }[] = [];
    for (const { accountId } of two) {
      await startAccountCheckout(services, c.orgId, accountId, undefined, (id) => id, [slot(currentMonth)]);
      intents.push(await db.paymentIntent.findFirstOrThrow({ where: { accountId } }));
    }
    await newPrice(c, 12_000n);
    await run(c, new Date(), 1);
    const marks = (await db.auditLog.findMany({ where: { organizationId: c.orgId, action: 'issue-finished' } }))
      .map((m) => m.after as { chargesAt: string; finishedAt: string })
      .sort((a, b) => a.finishedAt.localeCompare(b.finishedAt));
    expect(marks).toHaveLength(2);
    const charged = await db.charge.findMany({ where: { organizationId: c.orgId, type: 'FEE' }, orderBy: { createdAt: 'asc' } });
    const intentOf = (accountId: string) => intents.find((i) => i.accountId === accountId)!;
    const notice = (accountId: string, approvedAt: Date) => c.as((tx) => applyProviderPayment(tx, c.orgId, payments, {
      id: randomUUID(), status: 'APPROVED', amountCents: PRICE, refundedCents: 0n, currency: 'ARS', paidAt: approvedAt, approvedAt,
      externalReference: intentOf(accountId).id,
    }));
    // La primera tanda ya salió (la segunda todavía no): quien paga ahí ya la vio y paga la diferencia.
    await notice(charged[0]!.accountId, new Date(new Date(marks[0]!.finishedAt).getTime() + 1));
    // La segunda paga mientras sale la suya: conserva el precio.
    await notice(charged[1]!.accountId, new Date(marks[1]!.chargesAt));
    expect((await statement(c, charged[0]!.accountId)).totals.debtCents).toBe(2_000n);
    expect((await statement(c, charged[1]!.accountId)).totals.debtCents).toBe(0n);
  });

  it('quien se suma después recibe su cuota en la pasada siguiente, con la regla de alta', T, async () => {
    const c = await club();
    await member(c);
    await c.api.put('/collection-rules', { joinProration: 'NEXT_MONTH' }).expect(200);
    await run(c, noon('2030-04-01'));
    await c.as((tx) => createAccount(tx, c.orgId, {
      people: [{ firstName: 'Beto', lastName: 'Nuevo', categoryId: c.category, dni: '46000001', joinedOn: date('2030-04-12') }],
    }, c.userId));
    await run(c, noon('2030-04-12'));
    expect(await fees(c)).toHaveLength(1);
    await run(c, noon('2030-05-01'));
    expect((await fees(c)).filter((f) => f.month === '2030-5')).toHaveLength(2);
  });

  it('dos trabajos a la vez y la emisión manual, por tandas: una cuota por cuenta', T, async () => {
    const c = await club();
    for (let i = 0; i < 5; i += 1) await member(c);
    const month = todayInArgentina().slice(0, 7);
    const manual = async () => {
      const created = await c.api.post('/billing-periods', { year, month: currentMonth, dueDate: `${month}-10` });
      const id = created.body.id ?? (await db.billingPeriod.findFirstOrThrow({ where: { organizationId: c.orgId, year } })).id;
      // Puede chocar con la automática: no tiene que duplicar.
      await c.api.post(`/billing-periods/${id}/issue`, { expectedTotalCents: Number(PRICE) * 5 });
    };
    await Promise.all([run(c, new Date(), 2), run(c, new Date(), 2), manual()]);
    expect(await periods(c)).toBe(1);
    const issued = await fees(c);
    expect(issued).toHaveLength(5);
    expect(new Set(issued.map((f) => f.account)).size).toBe(5);
    const status = (await c.api.get('/billing-periods/auto').expect(200)).body;
    expect(status).toMatchObject({ enabled: true, day: 1, month: { issuedCount: 5, pendingCount: 0 }, blocked: [] });
  });

  it('apagada o antes del día elegido no hace nada, ni se encola', T, async () => {
    const [off, later, on] = [await club(), await club(), await club()];
    for (const c of [off, later, on]) await member(c);
    await settings(off, false);
    await settings(later, true, 20);
    await run(off, noon('2030-06-05'));
    await run(later, noon('2030-06-19'));
    expect(await periods(off) + await periods(later)).toBe(0);

    const queued = (c: Club) => db.job.findMany({ where: { organizationId: c.orgId, type: 'finance.auto-issue' }, select: { dedupeKey: true } });
    // 23:30 del 19 en Argentina; dos procesos a la vez.
    await Promise.all([enqueueAutoIssues(runtime, at('2030-06-20T02:30:00Z')), enqueueAutoIssues(runtime, at('2030-06-20T02:30:00Z'))]);
    expect(await queued(off)).toEqual([]);
    expect(await queued(later)).toEqual([]);
    expect(await queued(on)).toEqual([{ dedupeKey: 'auto-issue:2030-06-19T23' }]);
    await enqueueAutoIssues(runtime, at('2030-06-20T03:00:00Z'));
    expect(await queued(later)).toEqual([{ dedupeKey: 'auto-issue:2030-06-20T00' }]);
    // El trabajo corre con la fecha real.
    await drainJobs(runtime, createJobHandlers({ client: runtime } as Parameters<typeof createJobHandlers>[0]));
    expect(await periods(on)).toBe(1);
    expect(await periods(off)).toBe(0);
  });

  it('un mes sin cobro no crea período', T, async () => {
    const c = await club();
    await member(c);
    await c.as((tx) => setPrice(tx, c.orgId, c.category, PRICE, date('2030-01-01'), c.userId, [3, 4, 5]));
    await run(c, noon('2030-02-02'));
    expect(await periods(c)).toBe(0);
    await run(c, noon('2030-03-02'));
    expect(await fees(c)).toHaveLength(1);
  });

  it('falta un precio: emite el resto y lista a quién no, y lo cobra cuando se carga', T, async () => {
    const c = await club();
    await member(c);
    const unpriced = (await db.category.create({ data: { organizationId: c.orgId, name: 'Vitalicio' } })).id;
    await c.as((tx) => createAccount(tx, c.orgId, {
      people: [{ firstName: 'Caro', lastName: 'Sinprecio', categoryId: unpriced, dni: '46000002', joinedOn: date('2000-01-01') }],
    }, c.userId));
    await run(c, new Date());
    expect(await fees(c)).toHaveLength(1);
    expect((await c.api.get('/billing-periods/auto').expect(200)).body.blocked)
      .toMatchObject([{ personName: 'Sinprecio, Caro', reason: 'Falta el precio de Vitalicio' }]);
    await c.as((tx) => setPrice(tx, c.orgId, unpriced, 500n, date('2000-01-01'), c.userId));
    await run(c, new Date());
    expect((await fees(c)).map((f) => f.cents).sort()).toEqual([500n, PRICE].sort());
  });

  it('con disciplinas: sale la social, falta la disciplina sin precio', T, async () => {
    const c = await club();
    const { personId } = await member(c);
    await c.as(async (tx) => {
      const disciplineId = (await createDiscipline(tx, c.orgId, 'Vóley', c.userId)).id;
      const leagueId = (await createLeague(tx, c.orgId, disciplineId, 'Liga', c.userId)).id;
      const season = (await createSeason(tx, c.orgId, { year }, c.userId)).id;
      await addEquivalence(tx, c.orgId, leagueId, season, { name: 'Sub', birthYearFrom: year - 12, birthYearTo: year - 12 }, c.userId);
      await confirmEquivalences(tx, c.orgId, leagueId, season, c.userId);
      await tx.person.update({ where: { id: personId, organizationId: c.orgId }, data: { birthDate: date(`${year - 12}-05-05`) } });
      await enroll(tx, c.orgId, personId, { disciplineId, leagueId, startedOn: date('2000-01-01') }, c.userId);
    });
    await run(c, new Date());
    expect(await fees(c)).toMatchObject([{ cents: PRICE, by: null }]);
    expect((await c.api.get('/billing-periods/auto').expect(200)).body.blocked)
      .toMatchObject([{ reason: 'Falta el precio de Vóley, Activo' }]);
  });

  it('un adelanto con suba de precio conserva lo pagado', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    await pay(c, accountId, PRICE, [slot(currentMonth)]);
    await newPrice(c, 12_000n);
    await Promise.all([run(c, new Date()), run(c, new Date())]);
    expect((await statement(c, accountId)).totals).toMatchObject({ debtCents: 0n, creditCents: 0n, adjustedCents: 2_000n, advanceCents: 0n });
  });
});

describe('nadie paga dos veces el mismo mes', () => {
  const add = (c: Club, accountId: string | undefined, firstName: string) => {
    dni += 1;
    const person = { firstName, lastName: 'Mudanza', categoryId: c.category, dni: String(dni), joinedOn: '2000-01-01' };
    return accountId
      ? c.api.post(`/accounts/${accountId}/people`, person).expect(201)
      : c.api.post('/accounts', { people: [person] }).expect(201);
  };
  const move = (c: Club, personId: string, accountId: string) => c.api.patch(`/people/${personId}`, { accountId }).expect(200);
  const personOf = async (c: Club, firstName: string) =>
    (await db.person.findFirstOrThrow({ where: { organizationId: c.orgId, firstName } })).id;
  const total = async (c: Club) => (await fees(c)).reduce((acc, f) => acc + f.cents, 0n);

  for (const how of ['sola', 'a mano'] as const) {
    it(`mudar de cuenta a quien ya tiene cuota no emite otra (${how})`, T, async () => {
      const c = await club();
      const ana = await member(c);
      const month = todayInArgentina().slice(0, 7);
      const issue = async () => {
        if (how === 'sola') return run(c, new Date());
        const existing = await db.billingPeriod.findFirst({ where: { organizationId: c.orgId, year } });
        const id = existing?.id
          ?? (await c.api.post('/billing-periods', { year, month: currentMonth, dueDate: `${month}-10` }).expect(201)).body.id;
        const { totalCents } = (await c.api.get(`/billing-periods/${id}/preview`).expect(200)).body;
        await c.api.post(`/billing-periods/${id}/issue`, { expectedTotalCents: totalCents }).expect(200);
      };
      await issue();

      // A una cuenta nueva que todavía no tiene cuota: sale solo la de quien estaba ahí.
      await add(c, undefined, 'Beto');
      const beto = await db.person.findFirstOrThrow({ where: { organizationId: c.orgId, firstName: 'Beto' } });
      await move(c, ana.personId, beto.accountId);
      await issue();
      expect(await total(c)).toBe(2n * PRICE);

      // Alguien que se suma a una cuenta ya emitida paga la suya aparte; si después se muda, no la paga otra vez.
      await add(c, ana.accountId, 'Caro');
      await issue();
      expect(await total(c)).toBe(3n * PRICE);
      await add(c, undefined, 'Dani');
      const dani = await db.person.findFirstOrThrow({ where: { organizationId: c.orgId, firstName: 'Dani' } });
      await move(c, await personOf(c, 'Caro'), dani.accountId);
      await move(c, ana.personId, dani.accountId);
      await issue();
      expect(await total(c)).toBe(4n * PRICE);
      expect((await c.api.get('/billing-periods/auto').expect(200)).body.month.pendingCount).toBe(0);
    });
  }

  it('quien se suma a una cuenta ya emitida recibe su cuota aparte, proporcional y una sola vez', T, async () => {
    const c = await club();
    const ana = await member(c);
    await c.api.put('/collection-rules', { joinProration: 'PRORATED' }).expect(200);
    await run(c, noon('2030-04-01'));
    const [first] = await db.charge.findMany({ where: { organizationId: c.orgId, type: 'FEE' } });
    const join = (firstName: string, joinedOn: string) => c.as((tx) => addPerson(tx, c.orgId, ana.accountId, {
      firstName, lastName: 'Adelanta', categoryId: c.category, dni: String(dni += 1), joinedOn: date(joinedOn),
    }, c.userId));
    await join('Beto', '2030-04-16');
    await join('Caro', '2030-04-21');
    await join('Dani', '2030-05-02');
    // Dos trabajos a la vez: la base deja una sola por socio y mes.
    await Promise.all([run(c, noon('2030-04-22')), run(c, noon('2030-04-22'))]);
    await run(c, noon('2030-04-23'));

    const charges = await db.charge.findMany({ where: { organizationId: c.orgId, type: 'FEE' }, orderBy: { amountCents: 'desc' } });
    expect(charges.map((x) => [x.concept, x.amountCents, x.accountId])).toEqual([
      ['Cuota 04/2030', PRICE, ana.accountId],
      ['Cuota 04/2030 (Beto: 15 de 30 días)', PRICE / 2n, ana.accountId],
      ['Cuota 04/2030 (Caro: 10 de 30 días)', 3_333n, ana.accountId],
    ]);
    expect(charges[0]).toEqual(first);
    expect(charges.slice(1).every((x) => x.personId !== null && x.memberIds.length === 1 && x.memberIds[0] === x.personId)).toBe(true);
    // El mes sigue siendo «por cuenta» y completo, también para la pantalla de Cuotas.
    const id = first!.billingPeriodId!;
    expect(await c.as((tx) => billingModeOf(tx, c.orgId, id))).toBe('ACCOUNT');
    expect((await c.api.get('/billing-periods/incomplete').expect(200)).body.incomplete.map((p: { id: string }) => p.id)).not.toContain(id);

    // En mayo vuelven a estar todos en la cuota de la cuenta.
    await run(c, noon('2030-05-03'));
    const may = await db.charge.findMany({ where: { organizationId: c.orgId, type: 'FEE', billingPeriodId: { not: id } } });
    expect(may).toHaveLength(1);
    expect(may[0]).toMatchObject({ personId: null, amountCents: 3n * PRICE + 9_677n });
    expect(may[0]!.memberIds).toHaveLength(4);
  });

  it('se suma un mes que falta: el resumen lo cuenta, lo anulado no vuelve y el exento no paga', T, async () => {
    const c = await club();
    const ana = await member(c);
    const month = todayInArgentina().slice(0, 7);
    const { id } = (await c.api.post('/billing-periods', { year, month: currentMonth, dueDate: `${month}-10` }).expect(201)).body;
    await c.api.post(`/billing-periods/${id}/issue`, { expectedTotalCents: Number(PRICE) }).expect(200);
    const fee = await db.charge.findFirstOrThrow({ where: { organizationId: c.orgId, type: 'FEE' } });
    await c.as((tx) => adjustCharge(tx, c.orgId, fee.id, { type: 'VOID', reason: 'No corresponde' }, c.userId));
    const free = (await c.as((tx) => createCategory(tx, c.orgId, { name: 'Honorario', amountCents: 0n }, c.userId))).id;
    await add(c, ana.accountId, 'Beto');
    await c.as((tx) => addPerson(tx, c.orgId, ana.accountId, {
      firstName: 'Caro', lastName: 'Adelanta', categoryId: free, dni: String(dni += 1), joinedOn: date('2000-01-01'),
    }, c.userId));

    expect((await c.api.get('/billing-periods/incomplete').expect(200)).body.incomplete).toContainEqual({ id, missingCount: 1 });
    const preview = (await c.api.get(`/billing-periods/${id}/preview`).expect(200)).body;
    expect(preview).toMatchObject({ totalCents: Number(PRICE), alreadyIssuedCount: 1, exemptCount: 0 });
    expect(preview.items).toMatchObject([{ accountId: ana.accountId, personId: await personOf(c, 'Beto'), personName: 'Mudanza, Beto' }]);
    await c.api.post(`/billing-periods/${id}/issue`, { expectedTotalCents: Number(PRICE) }).expect(200);
    await run(c, new Date());
    expect(await fees(c)).toHaveLength(2);
    expect((await statement(c, ana.accountId)).totals.debtCents).toBe(PRICE);
  });

  it('sin persona no entra la beca de otro socio ni una regla que no corresponde', T, async () => {
    const c = await club();
    const [a, b] = [await member(c), await member(c)];
    await c.as(async (tx) => {
      const disciplineId = (await createDiscipline(tx, c.orgId, 'Vóley', c.userId)).id;
      await setDisciplinePrice(tx, c.orgId, { categoryId: c.category, disciplineId, amountCents: 6_000n, validFrom: date('2000-01-01') }, c.userId);
      await grantScholarship(tx, c.orgId, a.personId, {
        disciplineId: null, valueType: 'PERCENT', percentBp: 5_000, validFrom: date('2000-01-01'), reason: 'Media beca',
      }, c.userId);
    });
    await run(c, new Date());
    const chargeOf = (personId: string) => db.charge.findFirstOrThrow({ where: { organizationId: c.orgId, personId } });
    const [mine, other] = [await chargeOf(a.personId), await chargeOf(b.personId)];
    const { id: scholarshipId } = await db.scholarship.findFirstOrThrow({ where: { organizationId: c.orgId } });
    const insert = (chargeId: string, kind: 'SCHOLARSHIP' | 'SIBLING') => c.as((tx) => tx.chargeAdjustment.create({
      data: { organizationId: c.orgId, chargeId, type: 'DISCOUNT', kind, scholarshipId, amountCents: 100n, reason: 'x', userId: null },
    }));
    await expect(insert(other.id, 'SCHOLARSHIP')).rejects.toThrow(/permiso/);
    await expect(insert(mine.id, 'SIBLING')).rejects.toThrow(/permiso/);
    await insert(mine.id, 'SCHOLARSHIP');
  });

  it('no se encola un club que nunca emitió', T, async () => {
    const c = await club(false);
    await member(c);
    await enqueueAutoIssues(runtime, at('2031-06-05T12:00:00Z'));
    expect(await db.job.count({ where: { organizationId: c.orgId, type: 'finance.auto-issue' } })).toBe(0);
    await issuedOnce(c.orgId);
    await enqueueAutoIssues(runtime, at('2031-06-05T12:00:00Z'));
    expect(await db.job.count({ where: { organizationId: c.orgId, type: 'finance.auto-issue' } })).toBe(1);
  });

  it('avisa el vencimiento corrido y que lo frenado por precio sale solo', T, async () => {
    const c = await club();
    await db.organization.update({ where: { id: c.orgId }, data: { dueDay: 1 } });
    const unpriced = (await db.category.create({ data: { organizationId: c.orgId, name: 'Vitalicio' } })).id;
    await c.as((tx) => createAccount(tx, c.orgId, {
      people: [{ firstName: 'Caro', lastName: 'Sinprecio', categoryId: unpriced, dni: '46000003', joinedOn: date('2000-01-01') }],
    }, c.userId));
    const status = async () => (await c.api.get('/billing-periods/auto').expect(200)).body.month;
    expect(await status()).toMatchObject({ pendingCount: 0, waitingForPrice: true, lateDueDate: null });
    await member(c);
    const late = todayInArgentina().slice(8) === '01' ? null : expect.any(String);
    expect(await status()).toMatchObject({ pendingCount: 1, waitingForPrice: false, lateDueDate: late });
    await run(c, new Date());
    expect(await status()).toMatchObject({ pendingCount: 0, waitingForPrice: true, lateDueDate: late });
  });
});
