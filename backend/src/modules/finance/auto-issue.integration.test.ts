import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { drainJobs, enqueueAutoIssues } from '../../infrastructure/jobs/queue';
import { createJobHandlers } from '../../jobs';
import { parseDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { adminClient, apiAs, createTokens, createUser, deleteOrganizations, runtimeClient, type TestUser } from '../../testing/helpers';
import { recordManualPayment } from '../payments/payments.service';
import { createAccount, createCategory, setPrice } from '../people/people.service';
import { enroll } from '../sports/enrollments.service';
import { addEquivalence, confirmEquivalences, createDiscipline, createLeague, createSeason } from '../sports/sports.service';
import type { AdvanceSlot } from './advances';
import { autoIssue } from './auto-issue.service';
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

let app: Express;
let tokens: Awaited<ReturnType<typeof createTokens>>;

async function club() {
  const org = await db.organization.create({ data: { name: 'Emisión', slug: `auto-${randomUUID().slice(0, 12)}` } });
  orgs.push(org.id);
  const owner: TestUser = await createUser(tokens, 'duena');
  authUsers.push(owner.authUserId);
  const user = await db.user.create({ data: { authUserId: owner.authUserId, email: owner.email } });
  await db.organizationMembership.create({ data: { organizationId: org.id, userId: user.id, role: 'OWNER' } });
  const as = <R>(fn: (tx: TenantTransaction) => Promise<R>) => withTenant(org.id, fn, runtime, { timeoutMs: 60_000 });
  const category = (await as((tx) => createCategory(tx, org.id, { name: 'Activo', amountCents: PRICE, validFrom: date('2000-01-01') }, user.id))).id;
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
const periods = (c: Club) => db.billingPeriod.count({ where: { organizationId: c.orgId } });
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
      const id = created.body.id ?? (await db.billingPeriod.findFirstOrThrow({ where: { organizationId: c.orgId } })).id;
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
