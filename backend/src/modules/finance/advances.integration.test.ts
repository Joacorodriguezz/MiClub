import { randomBytes, randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import type { Services } from '../../config/services';
import { createCrypto } from '../../infrastructure/crypto/crypto';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import type { PaymentProvider, ProviderPayment } from '../../infrastructure/payments/provider';
import { MERCADO_PAGO } from '../../infrastructure/payments/info';
import { parseDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { adminClient, apiAs, createTokens, createUser, deleteOrganizations, runtimeClient, type TestUser } from '../../testing/helpers';
import { paymentLinks, startAccountCheckout } from '../payments/checkout.service';
import { applyProviderPayment } from '../payments/sync.service';
import { recordManualPayment, reverseManualPayment } from '../payments/payments.service';
import { createAccount, createCategory, setPrice, updatePerson } from '../people/people.service';
import { type AdvanceSlot, listAdvances } from './advances';
import { advanceOptions, listPaymentReviews, releaseAdvance } from './advances.service';
import { enroll } from '../sports/enrollments.service';
import { addEquivalence, confirmEquivalences, createDiscipline, createLeague, createSeason } from '../sports/sports.service';
import { createBillingPeriod, issueBillingPeriod } from './billing-periods.service';
import { issueDisciplineFees } from './discipline-billing.service';
import { getIntentResult } from '../payments/intent-result';
import { getAccountLibreta, getPersonLibreta } from './libreta.service';
import { grantScholarship, revokeScholarship, setDisciplinePrice } from './pricing.service';
import { accountsWithCredit } from './balances.service';
import { updateCollectionRules } from './collection-rules.service';
import { adjustCharge, createCharge, previewFees } from './fees.service';
import { applyLateFees } from './late-fees.service';
import { allocateOpenBalances, ALLOCATION_BATCH, getAccountStatement } from './ledger.service';

/**
 * Adelanto de cuotas contra Postgres real. La temporada es la del año en curso, así que los meses se
 * calculan desde hoy; en diciembre queda solo diciembre.
 */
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

async function club() {
  const org = await db.organization.create({ data: { name: 'Adelantos', slug: `adv-${randomUUID().slice(0, 12)}` } });
  orgs.push(org.id);
  const owner: TestUser = await createUser(tokens, 'duena');
  authUsers.push(owner.authUserId);
  const user = await db.user.create({ data: { authUserId: owner.authUserId, email: owner.email } });
  await db.organizationMembership.create({ data: { organizationId: org.id, userId: user.id, role: 'OWNER' } });
  await db.paymentIntegration.create({
    data: {
      organizationId: org.id, providerUserId: `mp-${randomUUID()}`, accessTokenEnc: crypto.encrypt('ACCESS', org.id),
      tokenExpiresAt: new Date(Date.now() + 180 * 86400_000), connectedByUserId: user.id,
    },
  });
  const as = <R>(fn: (tx: TenantTransaction) => Promise<R>) => withTenant(org.id, fn, runtime, { timeoutMs: 60_000 });
  const category = (await as((tx) => createCategory(tx, org.id, { name: 'Activo', amountCents: PRICE, validFrom: date('2000-01-01') }, user.id))).id;
  return { orgId: org.id, userId: user.id, as, category, api: apiAs(app, owner, org.id) };
}
type Club = Awaited<ReturnType<typeof club>>;

let dni = 40_000_000;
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

const issue = (c: Club, month: number) =>
  c.as(async (tx) => {
    const period = (await tx.billingPeriod.findFirst({ where: { organizationId: c.orgId, year, month } }))
      ?? await createBillingPeriod(tx, c.orgId, { year, month, dueDate: date(`${year}-${String(month).padStart(2, '0')}-10`) });
    const { items } = await previewFees(tx, c.orgId, period.id);
    return issueBillingPeriod(tx, c.orgId, period.id, items, c.userId);
  });

const statement = (c: Club, accountId: string) => c.as((tx) => getAccountStatement(tx, c.orgId, accountId));

const newPrice = (c: Club, amountCents: bigint) =>
  c.as((tx) => setPrice(tx, c.orgId, c.category, amountCents, date(`${year}-01-01`), c.userId));

const online = (
  c: Club, intentId: string, amountCents: bigint, id = randomUUID(), status: ProviderPayment['status'] = 'APPROVED', refundedCents = 0n,
) => {
  const payment: ProviderPayment = {
    id, status, amountCents, refundedCents, currency: 'ARS', paidAt: new Date(), approvedAt: new Date(), externalReference: intentId,
  };
  return c.as((tx) => applyProviderPayment(tx, c.orgId, payments, payment));
};

const checkout = async (c: Club, accountId: string, advance: AdvanceSlot[]) => {
  await startAccountCheckout(services, c.orgId, accountId, undefined, (id) => id, advance);
  return db.paymentIntent.findFirstOrThrow({ where: { accountId }, orderBy: { createdAt: 'desc' } });
};

beforeAll(async () => {
  tokens = await createTokens();
  app = createApp({ auth: { runtimeClient: runtime, keys: tokens.keys }, services });
});

afterAll(async () => {
  await deleteOrganizations(db, orgs);
  await db.user.deleteMany({ where: { authUserId: { in: authUsers } } });
  await Promise.all([db.$disconnect(), runtime.$disconnect()]);
});

describe('adelanto de cuotas cargado por el club', () => {
  it('sin decir qué se adelanta no se puede cobrar de más', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    await expect(pay(c, accountId, PRICE)).rejects.toMatchObject({ status: 409 });
    await expect(pay(c, accountId, PRICE - 1n, [slot(currentMonth)])).rejects.toMatchObject({ status: 409 });
    await expect(pay(c, accountId, PRICE + 1n, [slot(currentMonth)])).rejects.toMatchObject({ status: 409 });
    expect(await db.payment.count({ where: { accountId } })).toBe(0);
  });

  it('solo meses sin emitir de la temporada en curso', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const { options } = await c.as((tx) => advanceOptions(tx, c.orgId, accountId));
    expect(options.map((o) => o.month)).toEqual(Array.from({ length: 13 - currentMonth }, (_, i) => currentMonth + i));
    expect(options[0]).toMatchObject({ amountCents: PRICE, status: 'AVAILABLE' });
    await expect(pay(c, accountId, PRICE, [{ ...slot(1), year: year + 1 }])).rejects.toMatchObject({ status: 409 });
    await issue(c, currentMonth);
    const after = await c.as((tx) => advanceOptions(tx, c.orgId, accountId));
    expect(after.options.map((o) => o.month)).not.toContain(currentMonth);
  });

  it('queda reservado, no se consume en otra deuda y se aplica al emitir', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    await pay(c, accountId, PRICE, [slot(currentMonth)]);
    await c.as(async (tx) => {
      await createCharge(tx, c.orgId, { accountId, type: 'EXTRAORDINARY', concept: 'Rifa', amountCents: 500n, dueDate: date(`${year}-01-01`) }, c.userId);
    });
    let s = await statement(c, accountId);
    expect(s.totals).toMatchObject({ debtCents: 500n, creditCents: PRICE, advanceCents: PRICE });
    expect(s.advances).toMatchObject([{ month: currentMonth, status: 'PENDING', amountCents: PRICE }]);
    // Adelantar dos veces el mismo mes no.
    await expect(pay(c, accountId, PRICE + 500n, [slot(currentMonth)])).rejects.toMatchObject({ status: 409 });

    await issue(c, currentMonth);
    await issue(c, currentMonth);
    s = await statement(c, accountId);
    expect(s.advances).toMatchObject([{ status: 'APPLIED', appliedCents: PRICE, heldCents: 0n }]);
    expect(s.totals).toMatchObject({ debtCents: 500n, creditCents: 0n, advanceCents: 0n });
  });

  it('con el precio congelado apagado, si sube queda la diferencia; si baja, el sobrante espera una decisión', T, async () => {
    const up = await club();
    const a = await member(up);
    await up.as((tx) => updateCollectionRules(tx, up.orgId, { freezeAdvancePrice: false }, up.userId));
    await pay(up, a.accountId, PRICE, [slot(currentMonth)]);
    await newPrice(up, PRICE + 2_000n);
    await issue(up, currentMonth);
    expect((await statement(up, a.accountId)).totals).toMatchObject({ debtCents: 2_000n, advanceCents: 0n });

    const down = await club();
    const b = await member(down);
    await pay(down, b.accountId, PRICE, [slot(currentMonth)]);
    await newPrice(down, PRICE - 3_000n);
    await issue(down, currentMonth);
    const s = await statement(down, b.accountId);
    expect(s.advances).toMatchObject([{ status: 'SURPLUS', appliedCents: PRICE - 3_000n, heldCents: 3_000n }]);
    expect(s.totals).toMatchObject({ debtCents: 0n, creditCents: 3_000n });
    const review = await down.as((tx) => listPaymentReviews(tx, down.orgId));
    expect(review.advances).toMatchObject([{ accountId: b.accountId, status: 'SURPLUS', heldCents: 3_000n }]);

    await down.as((tx) => releaseAdvance(tx, down.orgId, b.accountId, review.advances[0]!.id, down.userId, 'Queda para otra cuota'));
    expect((await statement(down, b.accountId)).totals).toMatchObject({ creditCents: 3_000n, advanceCents: 0n });
  });

  it('si la persona se da de baja el dinero queda visible', T, async () => {
    const c = await club();
    const { accountId, personId } = await member(c);
    await pay(c, accountId, PRICE, [slot(currentMonth)]);
    await c.as((tx) => updatePerson(tx, c.orgId, personId, { status: 'INACTIVE' }, c.userId));
    const review = await c.as((tx) => listPaymentReviews(tx, c.orgId));
    expect(review.advances).toMatchObject([{ accountId, status: 'NO_CHARGE', heldCents: PRICE }]);
  });

  it('anular el pago deshace el adelanto y lo ya aplicado', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const before = await pay(c, accountId, PRICE, [slot(currentMonth)]);
    await c.as((tx) => reverseManualPayment(tx, c.orgId, accountId, before.payment.id, c.userId, 'Error'));
    expect((await statement(c, accountId)).advances).toEqual([]);

    const again = await pay(c, accountId, PRICE, [slot(currentMonth)]);
    await issue(c, currentMonth);
    expect((await statement(c, accountId)).totals.debtCents).toBe(0n);
    await c.as((tx) => reverseManualPayment(tx, c.orgId, accountId, again.payment.id, c.userId, 'Error'));
    const s = await statement(c, accountId);
    expect(s.totals).toMatchObject({ debtCents: PRICE, creditCents: 0n, advanceCents: 0n });
    expect(s.advances).toEqual([]);
  });

  it('un reintento con la misma clave no adelanta dos veces', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const key = randomUUID();
    const first = await pay(c, accountId, PRICE, [slot(currentMonth)], key);
    const second = await pay(c, accountId, PRICE, [slot(currentMonth)], key);
    expect(second).toMatchObject({ replayed: true, payment: { id: first.payment.id } });
    await expect(pay(c, accountId, PRICE, undefined, key)).rejects.toMatchObject({ status: 409 });
    expect(await db.paymentAdvance.count({ where: { accountId } })).toBe(1);
  });

  it('emisión y pago a la vez: la cuota queda paga o el adelanto se rechaza, nunca plata perdida', T, async () => {
    for (let round = 0; round < 4; round += 1) {
      const c = await club();
      const { accountId } = await member(c);
      const [paid, issued] = await Promise.allSettled([pay(c, accountId, PRICE, [slot(currentMonth)]), issue(c, currentMonth)]);
      expect(issued.status).toBe('fulfilled');
      const s = await statement(c, accountId);
      if (paid.status === 'fulfilled') {
        expect(s.totals).toMatchObject({ debtCents: 0n, creditCents: 0n, advanceCents: 0n });
      } else {
        expect(paid.reason).toMatchObject({ status: 409 });
        expect(s.totals).toMatchObject({ debtCents: PRICE, creditCents: 0n });
      }
    }
  });

  it('dos cargas simultáneas del mismo mes: entra una sola', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const results = await Promise.allSettled([pay(c, accountId, PRICE, [slot(currentMonth)]), pay(c, accountId, PRICE, [slot(currentMonth)])]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await db.paymentAdvance.count({ where: { accountId } })).toBe(1);
  });
});

describe('adelanto con disciplinas', () => {
  it('cotiza como la emisión (con beca), y cada cuota adelantada va a la suya', T, async () => {
    const c = await club();
    const { accountId, personId } = await member(c);
    const futbol = await c.as(async (tx) => {
      await tx.person.update({ where: { id: personId, organizationId: c.orgId }, data: { birthDate: date(`${year - 12}-05-05`) } });
      const discipline = (await createDiscipline(tx, c.orgId, 'Fútbol', c.userId)).id;
      const league = (await createLeague(tx, c.orgId, discipline, 'Liga', c.userId)).id;
      const season = (await createSeason(tx, c.orgId, { year }, c.userId)).id;
      await addEquivalence(tx, c.orgId, league, season, { name: 'Sub', birthYearFrom: year - 12, birthYearTo: year - 12 }, c.userId);
      await confirmEquivalences(tx, c.orgId, league, season, c.userId);
      await setDisciplinePrice(tx, c.orgId, { categoryId: c.category, disciplineId: discipline, amountCents: 6_000n, validFrom: date('2000-01-01') }, c.userId);
      await enroll(tx, c.orgId, personId, { disciplineId: discipline, leagueId: league, startedOn: date(`${year}-01-01`) }, c.userId);
      await grantScholarship(tx, c.orgId, personId, {
        disciplineId: discipline, valueType: 'PERCENT', percentBp: 5000, validFrom: date(`${year}-01-01`), reason: 'Media beca',
      }, c.userId);
      return discipline;
    });
    const { options } = await c.as((tx) => advanceOptions(tx, c.orgId, accountId));
    const now = options.filter((o) => o.month === currentMonth);
    expect(now.map((o) => [o.disciplineId, o.amountCents]).sort()).toEqual([[futbol, 3_000n], [null, PRICE]].sort());

    // Solo la de fútbol: la social queda como deuda y el adelanto no se le aplica.
    await pay(c, accountId, 3_000n, [{ year, month: currentMonth, personId, disciplineId: futbol }]);
    await c.as(async (tx) => {
      const period = await createBillingPeriod(tx, c.orgId, { year, month: currentMonth, dueDate: date(`${year}-${String(currentMonth).padStart(2, '0')}-10`) });
      await issueDisciplineFees(tx, c.orgId, period.id, null, c.userId);
    });
    const s = await statement(c, accountId);
    expect(s.advances).toMatchObject([{ disciplineName: 'Fútbol', status: 'APPLIED', appliedCents: 3_000n }]);
    expect(s.totals).toMatchObject({ debtCents: PRICE, creditCents: 0n });
  });
});

describe('adelanto pagando desde la app', () => {
  it('el servidor calcula el importe y el adelanto se acredita una sola vez', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const intent = await checkout(c, accountId, [slot(currentMonth)]);
    expect(intent.amountCents).toBe(PRICE);
    // Tocar pagar dos veces vuelve al mismo checkout.
    expect((await checkout(c, accountId, [slot(currentMonth)])).id).toBe(intent.id);
    const id = randomUUID();
    expect(await online(c, intent.id, PRICE, id)).toBe('recorded');
    expect(await online(c, intent.id, PRICE, id)).toBe('unchanged');
    const s = await statement(c, accountId);
    expect(s.advances).toMatchObject([{ status: 'PENDING', amountCents: PRICE }]);
    expect((await c.as((tx) => listPaymentReviews(tx, c.orgId))).excess).toEqual([]);
  });

  it('si el club cargó el mismo adelanto en efectivo, el pago online entra y queda para revisar', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const intent = await checkout(c, accountId, [slot(currentMonth)]);
    await pay(c, accountId, PRICE, [slot(currentMonth)]);
    expect(await online(c, intent.id, PRICE)).toBe('recorded');
    expect(await db.paymentAdvance.count({ where: { accountId } })).toBe(1);
    const { excess } = await c.as((tx) => listPaymentReviews(tx, c.orgId));
    expect(excess).toMatchObject([{ accountId, reason: 'ONLINE_EXCESS', excessCents: PRICE }]);
    await c.api.post(`/payments/${excess[0]!.paymentId}/review/resolve`, { reason: 'Se devuelve en caja' }).expect(200);
    expect((await c.as((tx) => listPaymentReviews(tx, c.orgId))).excess).toEqual([]);
  });

  it('si el mes se emitió y se pagó antes de acreditarse, el dinero queda como sobrante', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const intent = await checkout(c, accountId, [slot(currentMonth)]);
    await issue(c, currentMonth);
    await pay(c, accountId, PRICE);
    expect(await online(c, intent.id, PRICE)).toBe('recorded');
    const review = await c.as((tx) => listPaymentReviews(tx, c.orgId));
    expect(review.advances).toMatchObject([{ accountId, status: 'SURPLUS', heldCents: PRICE }]);
    expect((await statement(c, accountId)).totals).toMatchObject({ debtCents: 0n, creditCents: PRICE });
  });

  it('link público y API del club: opciones, pago y libreta', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const link = (await c.as((tx) => paymentLinks(tx, services, c.orgId, [accountId]))).get(accountId)!;
    const token = link.split('/').pop()!;
    const open = await request(app).get(`/api/v1/public/pay/${token}`).expect(200);
    expect(open.body.advanceOptions[0]).toMatchObject({ month: currentMonth, amountCents: Number(PRICE), available: true });
    // Sin sesión: ni ids de pago, cuenta o persona, ni nombre completo, ni estado interno.
    expect(Object.keys(open.body).sort()).toEqual([
      'accountName', 'advanceCents', 'advanceOptions', 'advancePriceFrozen', 'advances', 'canPayOnline', 'charges', 'creditCents', 'debtCents',
      'organizationColor', 'organizationName', 'organizationSecondaryColor', 'paymentMethod', 'paymentStatus', 'receipt', 'transfer',
    ]);
    // Cuenta de una sola persona: nombre de pila e inicial, no «Apellido, Nombre».
    expect(open.body).toMatchObject({ accountName: 'Ana A.', creditCents: 0, advanceCents: 0 });
    expect(Object.keys(open.body.advanceOptions[0]).sort()).toEqual(
      ['amountCents', 'available', 'disciplineName', 'firstName', 'month', 'ref', 'year'],
    );
    await request(app).post(`/api/v1/public/pay/${token}/checkout`).send({ advance: ['0'.repeat(32)] }).expect(409);
    await request(app).post(`/api/v1/public/pay/${token}/checkout`).send({ advance: [open.body.advanceOptions[0].ref] }).expect(200);

    const options = await c.api.get(`/accounts/${accountId}/advance-options`).expect(200);
    expect(options.body.year).toBe(year);
    const res = await c.api.post(`/accounts/${accountId}/payments`, {
      method: 'CASH', amountCents: Number(PRICE), externalReference: randomUUID(), advance: [slot(currentMonth)],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const libreta = await c.api.get(`/accounts/${accountId}/libreta`).expect(200);
    expect(libreta.body.advances).toMatchObject([{ month: currentMonth, status: 'PENDING' }]);
    const paid = await request(app).get(`/api/v1/public/pay/${token}`).expect(200);
    expect(Object.keys(paid.body.advances[0]).sort()).toEqual(['amountCents', 'disciplineName', 'firstName', 'month', 'priceFrozen', 'year']);
    expect(paid.body).toMatchObject({ creditCents: Number(PRICE), advanceCents: Number(PRICE) });
    const treasury = await c.api.get(`/accounts/${accountId}/statement`).expect(200);
    expect(Object.keys(treasury.body.advances[0]).sort()).toEqual([
      'accountId', 'amountCents', 'appliedCents', 'disciplineId', 'disciplineName', 'heldCents', 'id', 'month',
      'paymentId', 'personId', 'personName', 'priceFrozen', 'status', 'year',
    ]);
  });

  it('un club no puede adelantar ni ver adelantos de otro', T, async () => {
    const [a, b] = [await club(), await club()];
    const { accountId } = await member(a);
    await pay(a, accountId, PRICE, [slot(currentMonth)]);
    await expect(pay(b, accountId, PRICE, [slot(currentMonth)])).rejects.toMatchObject({ status: 404 });
    expect(await b.as((tx) => listAdvances(tx, a.orgId))).toEqual([]);
    expect(await b.as((tx) => tx.paymentAdvance.count())).toBe(0);
    await b.api.get(`/accounts/${accountId}/advance-options`).expect(404);
    expect((await b.as((tx) => listPaymentReviews(tx, b.orgId)))).toEqual({ excess: [], advances: [] });
  });
});

describe('adelantos con recargos y devoluciones', () => {
  const withLateFee = (c: Club) =>
    c.as((tx) => updateCollectionRules(tx, c.orgId, {
      lateFee: { enabled: true, type: 'PERCENT', percentBp: 1000, daysAfterDue: 5 },
    }, c.userId, `${year - 1}-01-01`));
  const runLateFees = (c: Club) => c.as((tx) => applyLateFees(tx, c.orgId, `${year + 1}-02-01`));

  it('una cuota adelantada no genera recargo', T, async () => {
    const c = await club();
    await withLateFee(c);
    const ahead = await member(c);
    const late = await member(c);
    await pay(c, ahead.accountId, PRICE, [slot(currentMonth)]);
    await issue(c, currentMonth);
    expect((await runLateFees(c)).createdCount).toBe(1);
    expect((await db.charge.findFirstOrThrow({ where: { organizationId: c.orgId, type: 'LATE_FEE' } })).accountId).toBe(late.accountId);
  });

  it('anular un recargo pagado deja su plata a favor y no toca lo adelantado', T, async () => {
    const c = await club();
    await withLateFee(c);
    const { accountId } = await member(c);
    await c.as(async (tx) => {
      const period = await createBillingPeriod(tx, c.orgId, { year: year - 1, month: 6, dueDate: date(`${year - 1}-06-10`) });
      const { items } = await previewFees(tx, c.orgId, period.id);
      await issueBillingPeriod(tx, c.orgId, period.id, items, c.userId);
    });
    await runLateFees(c);
    await pay(c, accountId, PRICE + 1_000n + PRICE, [slot(currentMonth)]);
    const lateFee = await db.charge.findFirstOrThrow({ where: { accountId, type: 'LATE_FEE' } });
    const voided = await c.as((tx) => adjustCharge(tx, c.orgId, lateFee.id, { type: 'VOID', reason: 'Condonado' }, c.userId));
    expect(voided.releasedCents).toBe(1_000n);
    expect((await statement(c, accountId)).advances).toMatchObject([{ status: 'PENDING', heldCents: PRICE }]);
    await issue(c, currentMonth);
    const after = await statement(c, accountId);
    expect(after.advances).toMatchObject([{ status: 'APPLIED', heldCents: 0n }]);
    expect(after.totals).toMatchObject({ debtCents: 0n, creditCents: 1_000n });
  });

  it('devolución de un pago en línea antes de emitir: el adelanto se cae y el mes se puede volver a pagar', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const intent = await checkout(c, accountId, [slot(currentMonth)]);
    const id = randomUUID();
    await online(c, intent.id, PRICE, id);
    expect(await online(c, intent.id, PRICE, id, 'REVERSED')).toBe('reversed');
    expect((await statement(c, accountId)).advances).toEqual([]);
    expect((await c.as((tx) => advanceOptions(tx, c.orgId, accountId))).options[0]).toMatchObject({ status: 'AVAILABLE' });
    await issue(c, currentMonth);
    expect((await statement(c, accountId)).totals).toMatchObject({ debtCents: PRICE, creditCents: 0n });
  });

  it('devolución después de emitir: la cuota vuelve a deberse y puede generar recargo', T, async () => {
    const c = await club();
    await withLateFee(c);
    const { accountId } = await member(c);
    const intent = await checkout(c, accountId, [slot(currentMonth)]);
    const id = randomUUID();
    await online(c, intent.id, PRICE, id);
    await issue(c, currentMonth);
    expect((await runLateFees(c)).createdCount).toBe(0);
    expect(await online(c, intent.id, PRICE, id, 'REVERSED')).toBe('reversed');
    expect((await statement(c, accountId)).totals).toMatchObject({ debtCents: PRICE, creditCents: 0n });
    expect((await runLateFees(c)).createdCount).toBe(1);
  });
});

describe('pago en línea por menos de lo cotizado', () => {
  const quotedWithDebt = async () => {
    const c = await club();
    const { accountId } = await member(c);
    await c.as((tx) => createCharge(tx, c.orgId, {
      accountId, type: 'EXTRAORDINARY', concept: 'Rifa', amountCents: PRICE, dueDate: date(`${year}-12-31`),
    }, c.userId));
    const intent = await checkout(c, accountId, [slot(currentMonth)]);
    expect(intent.amountCents).toBe(2n * PRICE);
    return { c, accountId, intent };
  };

  it.each([
    ['alcanza justo para la deuda', PRICE, 0n],
    ['sobra algo que no llega a la cuota', PRICE + 5_000n, 5_000n],
  ])('%s: cubre la deuda, no reserva y queda para revisar', T, async (_, received, credit) => {
    const { c, accountId, intent } = await quotedWithDebt();
    expect(await online(c, intent.id, received)).toBe('recorded');
    const s = await statement(c, accountId);
    expect(s.totals).toMatchObject({ debtCents: 0n, creditCents: credit });
    expect(s.advances).toEqual([]);
    expect((await c.as((tx) => listPaymentReviews(tx, c.orgId))).excess)
      .toMatchObject([{ reason: 'ADVANCE_SHORT', excessCents: credit, shortCents: PRICE, amountCents: received }]);
  });

  it('ni para la deuda: se toma igual', T, async () => {
    const { c, accountId, intent } = await quotedWithDebt();
    expect(await online(c, intent.id, 4_000n)).toBe('recorded');
    expect((await statement(c, accountId)).totals).toMatchObject({ debtCents: PRICE - 4_000n, creditCents: 0n });
    expect((await c.as((tx) => listPaymentReviews(tx, c.orgId))).excess).toMatchObject([{ reason: 'ADVANCE_SHORT' }]);
  });
});

describe('reintentos con la misma Idempotency-Key', () => {
  const extra = (c: Club, accountId: string, concept: string) =>
    c.as((tx) => createCharge(tx, c.orgId, {
      accountId, type: 'EXTRAORDINARY', concept, amountCents: PRICE, dueDate: date(`${year}-12-31`),
    }, c.userId));

  it('el idéntico devuelve el original; cambiar el cargo prioritario es un conflicto', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const [a, b] = [await extra(c, accountId, 'A'), await extra(c, accountId, 'B')];
    const key = randomUUID();
    const send = (chargeId?: string) => c.api.post(`/accounts/${accountId}/payments`, {
      method: 'CASH', amountCents: Number(PRICE), externalReference: key, ...(chargeId ? { chargeId } : {}),
    }).set('Idempotency-Key', key);
    const first = await send(a.id);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const again = await send(a.id);
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
    expect((await send(b.id)).status).toBe(409);
    expect((await send()).status).toBe(409);
    expect(await db.payment.count({ where: { accountId } })).toBe(1);
  });

  it('una clave anterior al pedido guardado no da por hecha una imputación', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const a = await extra(c, accountId, 'A');
    const requestId = randomUUID();
    await db.payment.create({
      data: { organizationId: c.orgId, accountId, amountCents: PRICE, method: 'CASH', paidAt: new Date(), requestId },
    });
    const input = {
      accountId, amountCents: PRICE, method: 'CASH' as const, paidAt: null, externalReference: null, notes: null, requestId,
    };
    await expect(c.as((tx) => recordManualPayment(tx, c.orgId, input, c.userId))).resolves.toMatchObject({ replayed: true });
    await expect(c.as((tx) => recordManualPayment(tx, c.orgId, { ...input, chargeId: a.id }, c.userId)))
      .rejects.toMatchObject({ status: 409 });
  });
});

describe('reparto por tandas', () => {
  it('lo reservado no cuenta como dinero disponible hasta que su cuota se emite', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    await pay(c, accountId, PRICE, [slot(currentMonth)]);
    expect(await c.as((tx) => accountsWithCredit(tx, c.orgId, [accountId]))).toEqual([]);
    await issue(c, currentMonth);
    expect((await statement(c, accountId)).advances).toMatchObject([{ status: 'APPLIED' }]);
  });

  it('reparte en más de una tanda dentro de la misma transacción', T, async () => {
    const c = await club();
    const ids = Array.from({ length: ALLOCATION_BATCH + 1 }, () => randomUUID());
    await db.account.createMany({ data: ids.map((id) => ({ id, organizationId: c.orgId, name: 'Tanda' })) });
    await db.charge.createMany({
      data: ids.map((accountId) => ({
        organizationId: c.orgId, accountId, type: 'EXTRAORDINARY' as const, concept: 'Rifa', amountCents: PRICE, dueDate: new Date(),
      })),
    });
    await db.payment.createMany({
      data: ids.map((accountId) => ({ organizationId: c.orgId, accountId, amountCents: PRICE, method: 'CASH' as const, paidAt: new Date() })),
    });
    expect(await c.as((tx) => allocateOpenBalances(tx, c.orgId, ids))).toHaveLength(ids.length);
  });
});

describe('transferencia cargada a mano por más de la deuda', () => {
  it('pide elegir meses o dejar el resto para revisar; en efectivo se rechaza', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const send = (method: string, extra: object = {}) => {
      const key = randomUUID();
      return c.api.post(`/accounts/${accountId}/payments`, { method, amountCents: 15_000, externalReference: key, ...extra });
    };
    const rejected = await send('TRANSFER');
    expect(rejected.status).toBe(409);
    expect(rejected.body).toMatchObject({ excessCents: 15_000, options: ['advance', 'reviewExcess'] });
    const cash = await send('CASH');
    expect(cash.status).toBe(409);
    expect(cash.body.options).toBeUndefined();
    await send('CASH', { reviewExcess: true }).expect(400);
    expect(await db.payment.count({ where: { accountId } })).toBe(0);

    await send('TRANSFER', { reviewExcess: true }).expect(201);
    const reviews = () => c.as((tx) => listPaymentReviews(tx, c.orgId));
    expect((await reviews()).excess).toMatchObject([{ reason: 'TRANSFER_EXCESS', excessCents: 15_000n }]);
    // Una emisión posterior consume el sobrante: la revisión muestra lo de hoy y, en cero, sale.
    await issue(c, currentMonth);
    expect((await reviews()).excess).toMatchObject([{ excessCents: 5_000n }]);
    await c.as((tx) => createCharge(tx, c.orgId, {
      accountId, type: 'EXTRAORDINARY', concept: 'Rifa', amountCents: 5_000n, dueDate: date(`${year}-12-31`),
    }, c.userId));
    expect((await reviews()).excess).toEqual([]);
  });
});

describe('beca o anulación posterior a un adelanto pago', () => {
  it('devuelve con contraasiento lo que sobra y queda a favor', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const intent = await checkout(c, accountId, [slot(currentMonth)]);
    await online(c, intent.id, PRICE);
    await issue(c, currentMonth);
    const charge = await db.charge.findFirstOrThrow({ where: { accountId, type: 'FEE' } });
    const adjust = (input: { type: 'DISCOUNT' | 'VOID'; amountCents?: bigint }) =>
      c.as((tx) => adjustCharge(tx, c.orgId, charge.id, { ...input, reason: 'Beca' }, c.userId));
    await expect(adjust({ type: 'DISCOUNT', amountCents: 4_000n })).resolves.toMatchObject({ releasedCents: 4_000n });
    expect((await statement(c, accountId)).totals).toMatchObject({ debtCents: 0n, creditCents: 4_000n });
    await expect(adjust({ type: 'VOID' })).resolves.toMatchObject({ amountCents: 6_000n, releasedCents: 6_000n });
    expect((await statement(c, accountId)).totals).toMatchObject({ debtCents: 0n, creditCents: PRICE });
    await expect(adjust({ type: 'VOID' })).rejects.toMatchObject({ status: 409 });
    const net = await db.paymentAllocation.aggregate({ where: { chargeId: charge.id }, _sum: { amountCents: true } });
    expect(net._sum.amountCents).toBe(0n);
  });

  it('una cuota pagada sin adelanto sigue sin poder bonificarse', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    await issue(c, currentMonth);
    await pay(c, accountId, PRICE);
    const charge = await db.charge.findFirstOrThrow({ where: { accountId, type: 'FEE' } });
    await expect(c.as((tx) => adjustCharge(tx, c.orgId, charge.id, { type: 'DISCOUNT', amountCents: 1n, reason: 'x' }, c.userId)))
      .rejects.toMatchObject({ status: 409 });
  });
});

describe('adelanto de un mes que el club nunca emite', () => {
  it('aparece para revisar cuando el mes termina y se puede liberar', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const payment = await db.payment.create({
      data: { organizationId: c.orgId, accountId, amountCents: PRICE, method: 'CASH', paidAt: new Date() },
    });
    const advance = await db.paymentAdvance.create({
      data: { organizationId: c.orgId, paymentId: payment.id, accountId, year: year - 1, month: 12, amountCents: PRICE },
    });
    expect((await c.as((tx) => listPaymentReviews(tx, c.orgId))).advances).toMatchObject([{ id: advance.id, status: 'NO_CHARGE' }]);
    await expect(c.as((tx) => releaseAdvance(tx, c.orgId, accountId, advance.id, c.userId, 'No se cobró')))
      .resolves.toMatchObject({ releasedCents: PRICE });
  });
});

describe('plata a favor o reservada en el link público', () => {
  it('una familia se muestra con el nombre de la cuenta', T, async () => {
    const c = await club();
    const accountId = await c.as(async (tx) => (await createAccount(tx, c.orgId, {
      people: ['Uno', 'Dos'].map((firstName) => ({
        firstName, lastName: 'Ibarra', categoryId: c.category, dni: String(dni += 1), joinedOn: date('2000-01-01'),
      })),
    }, c.userId)).id);
    const link = (await c.as((tx) => paymentLinks(tx, services, c.orgId, [accountId]))).get(accountId)!;
    const res = await request(app).get(`/api/v1/public/pay/${link.split('/').pop()!}`).expect(200);
    expect(res.body.accountName).toBe('Familia Ibarra');
  });
});

describe('faltante y sobrante en el mismo pago', () => {
  it('la revisión dice cuánto quedó libre y cuánto no se reservó', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const intent = await checkout(c, accountId, [slot(currentMonth)]);
    expect(await online(c, intent.id, 4_000n)).toBe('recorded');
    const { excess } = await c.as((tx) => listPaymentReviews(tx, c.orgId));
    expect(excess).toMatchObject([{ reason: 'ADVANCE_SHORT', excessCents: 4_000n, shortCents: PRICE, refundedCents: 0n }]);
  });
});

describe('devolución parcial en línea con adelantos', () => {
  it('un faltante ya resuelto no vuelve a aparecer cuando llega la devolución', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const intent = await checkout(c, accountId, [slot(currentMonth)]);
    const id = randomUUID();
    await online(c, intent.id, 4_000n, id);
    const payment = await db.payment.findFirstOrThrow({ where: { accountId } });
    await c.api.post(`/payments/${payment.id}/review/resolve`, { reason: 'Lo completa en caja' }).expect(200);
    expect(await online(c, intent.id, 4_000n, id, 'APPROVED', 1_000n)).toBe('partial-refund');
    expect((await c.as((tx) => listPaymentReviews(tx, c.orgId))).excess)
      .toMatchObject([{ reason: 'PARTIAL_REFUND', shortCents: 0n, excessCents: 3_000n, refundedCents: 1_000n }]);
  });

  it('libera del último mes al primero, no deja disponible lo devuelto y queda para revisar', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const intent = await checkout(c, accountId, [slot(currentMonth)]);
    const id = randomUUID();
    await online(c, intent.id, 3n * PRICE, id);
    const payment = await db.payment.findFirstOrThrow({ where: { accountId } });
    for (const month of [1, 2]) {
      await db.paymentAdvance.create({
        data: { organizationId: c.orgId, paymentId: payment.id, accountId, year: year + 1, month, amountCents: PRICE },
      });
    }
    const refund = () => online(c, intent.id, 3n * PRICE, id, 'APPROVED', 15_000n);
    expect(await refund()).toBe('partial-refund');
    expect(await refund()).toBe('partial-refund');
    expect(await db.paymentRefund.count({ where: { paymentId: payment.id } })).toBe(1);
    let s = await statement(c, accountId);
    expect(s.advances.map((a) => [a.year, a.month, a.status])).toEqual([
      [year, currentMonth, 'PENDING'], [year + 1, 1, 'RELEASED'], [year + 1, 2, 'RELEASED'],
    ]);
    expect(s.totals).toMatchObject({ paidCents: 30_000n, creditCents: 15_000n, advanceCents: PRICE });
    expect(s.payments).toMatchObject([{ refundedCents: 15_000n }]);
    expect((await c.as((tx) => listPaymentReviews(tx, c.orgId))).excess)
      .toMatchObject([{ refundedCents: 15_000n, excessCents: 5_000n }]);
    const receipt = await c.api.get(`/payments/${payment.id}/receipt`).expect(200);
    expect(receipt.body).toMatchObject({ refundedCents: 15_000, creditCents: 5_000 });

    await issue(c, currentMonth);
    s = await statement(c, accountId);
    expect(s.totals).toMatchObject({ debtCents: 0n, creditCents: 5_000n, advanceCents: 0n });
  });

  it('informada junto con el pago: el mes que ya no está cubierto no se reserva', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const intent = await checkout(c, accountId, [slot(currentMonth)]);
    expect(await online(c, intent.id, PRICE, randomUUID(), 'APPROVED', 1n)).toBe('partial-refund');
    const s = await statement(c, accountId);
    expect(s.advances).toEqual([]);
    expect(s.totals).toMatchObject({ creditCents: PRICE - 1n, advanceCents: 0n });
    expect((await c.as((tx) => listPaymentReviews(tx, c.orgId))).excess)
      .toMatchObject([{ reason: 'ADVANCE_SHORT', shortCents: PRICE, excessCents: PRICE - 1n, refundedCents: 1n }]);
  });
});

describe('la base no deja mover plata fuera de las reglas (SQL directo como miclub_app)', () => {
  it('rechaza desaplicaciones, adelantos y cruces que no corresponden', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const other = await member(c);
    await issue(c, currentMonth);
    await pay(c, accountId, PRICE);
    const payment = await db.payment.findFirstOrThrow({ where: { accountId } });
    const fee = await db.charge.findFirstOrThrow({ where: { accountId, type: 'FEE' } });
    const otherFee = await db.charge.findFirstOrThrow({ where: { accountId: other.accountId, type: 'FEE' } });
    const release = (chargeId: string, cents: bigint) => c.as((tx) => tx.$executeRaw`
      INSERT INTO payment_allocations (organization_id, payment_id, charge_id, amount_cents)
      VALUES (${c.orgId}::uuid, ${payment.id}::uuid, ${chargeId}::uuid, ${-cents})`);
    // Cuota pagada sin adelanto, y cuota de otra cuenta.
    await expect(release(fee.id, 1n)).rejects.toThrow(/adelanto/);
    await expect(release(otherFee.id, 1n)).rejects.toThrow();
    // Un adelanto sobre plata ya aplicada, que sería la puerta para «liberarla» después.
    await expect(c.as((tx) => tx.$executeRaw`
      INSERT INTO payment_advances (organization_id, payment_id, account_id, year, month, amount_cents)
      VALUES (${c.orgId}::uuid, ${payment.id}::uuid, ${accountId}::uuid, ${year}::int, ${currentMonth}::int, ${PRICE})`))
      .rejects.toThrow(/plata libre/);
    // Un cruce de un adelanto contra una cuota de otro mes.
    const free = await db.payment.create({
      data: { organizationId: c.orgId, accountId, amountCents: PRICE, method: 'CASH', paidAt: new Date() },
    });
    const advance = await db.paymentAdvance.create({
      data: { organizationId: c.orgId, paymentId: free.id, accountId, year: year + 1, month: 1, amountCents: PRICE },
    });
    const settle = (applied: bigint) => c.as((tx) => tx.$executeRaw`
      INSERT INTO payment_advance_settlements (advance_id, organization_id, charge_id, applied_cents)
      VALUES (${advance.id}::uuid, ${c.orgId}::uuid, ${fee.id}::uuid, ${applied})`);
    await expect(settle(0n)).rejects.toThrow(/no corresponde/);
    expect((await statement(c, accountId)).totals.debtCents).toBe(0n);
  });

  it('lo desaplicado no supera lo que aplicó el adelanto', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    await pay(c, accountId, PRICE, [slot(currentMonth)]);
    await issue(c, currentMonth);
    const payment = await db.payment.findFirstOrThrow({ where: { accountId } });
    const fee = await db.charge.findFirstOrThrow({ where: { accountId, type: 'FEE' } });
    const release = (cents: bigint) => c.as((tx) => tx.paymentAllocation.create({
      data: { organizationId: c.orgId, paymentId: payment.id, chargeId: fee.id, amountCents: -cents },
    }));
    await release(PRICE);
    await expect(release(1n)).rejects.toThrow();
  });
});

describe('muchos adelantos en un club', () => {
  it('las revisiones filtran en la base y no pasan el límite de parámetros', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const payment = await db.payment.create({
      data: { organizationId: c.orgId, accountId, amountCents: 340_000_000n, method: 'CASH', paidAt: new Date() },
    });
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
      await tx.$executeRaw`
        INSERT INTO payment_advances (organization_id, payment_id, account_id, year, month, amount_cents)
        SELECT ${c.orgId}::uuid, ${payment.id}::uuid, ${accountId}::uuid,
               CASE WHEN g = 1 THEN ${year - 1}::int ELSE ${year + 1}::int END, 1 + g % 12, ${PRICE}
        FROM generate_series(1, 34000) g`;
    });
    const review = await c.as((tx) => listPaymentReviews(tx, c.orgId));
    expect(review.advances).toMatchObject([{ status: 'NO_CHARGE', year: year - 1 }]);
    expect(review.advances).toHaveLength(1);
  });
});


describe('precio congelado por pago adelantado', () => {
  const freeze = { kind: 'PRICE_FREEZE' as const };
  /** Precio nuevo cargado después del pago: rige desde el 1 de enero del año en curso. */
  const raise = newPrice;
  const feeCharges = (accountId: string) => db.charge.findMany({ where: { accountId, type: 'FEE' }, include: { adjustments: true } });
  const frozenCents = async (accountId: string) => (await db.chargeAdjustment.aggregate({
    where: { ...freeze, charge: { accountId } }, _sum: { amountCents: true },
  }))._sum.amountCents ?? 0n;
  const rules = (c: Club, freezeAdvancePrice: boolean) =>
    c.as((tx) => updateCollectionRules(tx, c.orgId, { freezeAdvancePrice }, c.userId));

  it('si sube (también varias veces) no se paga la diferencia: bonificación visible, sin recargo y todo cierra', T, async () => {
    const c = await club();
    await c.as((tx) => updateCollectionRules(tx, c.orgId, {
      lateFee: { enabled: true, type: 'PERCENT', percentBp: 1000, daysAfterDue: 5 },
    }, c.userId, `${year - 1}-01-01`));
    const { accountId } = await member(c);
    expect((await c.as((tx) => advanceOptions(tx, c.orgId, accountId))).priceFrozen).toBe(true);
    await pay(c, accountId, PRICE, [slot(currentMonth)]);
    await raise(c, 12_000n);
    await raise(c, 15_000n);
    await issue(c, currentMonth);
    await issue(c, currentMonth);
    const s = await statement(c, accountId);
    expect(s.totals).toMatchObject({ chargedCents: 15_000n, adjustedCents: 5_000n, appliedCents: PRICE, debtCents: 0n, creditCents: 0n });
    expect(s.charges[0]).toMatchObject({
      amountCents: 15_000n, status: 'PAID', adjustments: [{ kind: 'PRICE_FREEZE', amountCents: 5_000n }],
    });
    expect((await c.as((tx) => applyLateFees(tx, c.orgId, `${year + 1}-02-01`))).createdCount).toBe(0);
    const payment = await db.payment.findFirstOrThrow({ where: { accountId } });
    const receipt = await c.api.get(`/payments/${payment.id}/receipt`).expect(200);
    expect(receipt.body.bonuses).toMatchObject([{ amountCents: 5_000 }]);
    expect(await db.auditLog.count({ where: { organizationId: c.orgId, action: 'price-freeze' } })).toBe(1);

    // Anular el pago revierte también el beneficio.
    await c.as((tx) => reverseManualPayment(tx, c.orgId, accountId, payment.id, c.userId, 'Error'));
    expect(await frozenCents(accountId)).toBe(0n);
    const after = await statement(c, accountId);
    expect(after.totals).toMatchObject({ adjustedCents: 0n, debtCents: 15_000n, creditCents: 0n });
    expect((await feeCharges(accountId))[0]!.adjustments.map((a) => a.amountCents).sort()).toEqual([-5_000n, 5_000n]);
  });

  it('si baja, el sobrante queda a favor', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    await pay(c, accountId, PRICE, [slot(currentMonth)]);
    await raise(c, 8_000n);
    await issue(c, currentMonth);
    expect(await frozenCents(accountId)).toBe(0n);
    expect((await statement(c, accountId)).advances).toMatchObject([{ status: 'SURPLUS', heldCents: 2_000n }]);
  });

  it('hermanos: se congela la suba de los dos; el que cambia de categoría paga solo ese cambio', T, async () => {
    const c = await club();
    const bigger = (await c.as((tx) => createCategory(tx, c.orgId, { name: 'Mayor', amountCents: 14_000n, validFrom: date('2000-01-01') }, c.userId))).id;
    const family = async () => c.as(async (tx) => {
      const account = await createAccount(tx, c.orgId, {
        people: ['Uno', 'Dos'].map((firstName) => ({
          firstName, lastName: 'Ibarra', categoryId: c.category, dni: String(dni += 1), joinedOn: date('2000-01-01'),
        })),
      }, c.userId);
      return { accountId: account.id, people: await tx.person.findMany({ where: { accountId: account.id } }) };
    });
    const [same, moved] = [await family(), await family()];
    await pay(c, same.accountId, 2n * PRICE, [slot(currentMonth)]);
    await pay(c, moved.accountId, 2n * PRICE, [slot(currentMonth)]);
    await raise(c, 12_000n);
    await c.as((tx) => updatePerson(tx, c.orgId, moved.people[0]!.id, { categoryId: bigger }, c.userId));
    await issue(c, currentMonth);
    expect(await frozenCents(same.accountId)).toBe(4_000n);
    expect((await statement(c, same.accountId)).totals.debtCents).toBe(0n);
    // 14.000 + 12.000 = 26.000; a la lista de cuando pagó, 14.000 + 10.000 = 24.000: la suba es 2.000.
    expect(await frozenCents(moved.accountId)).toBe(2_000n);
    expect((await statement(c, moved.accountId)).totals).toMatchObject({ debtCents: 4_000n, creditCents: 0n });
  });

  it('cobro en línea: congela desde la cotización; con menos plata que la cotizada o devolución parcial, no', T, async () => {
    const c = await club();
    const [full, short, refunded] = [await member(c), await member(c), await member(c)];
    const intents = [];
    for (const m of [full, short, refunded]) intents.push(await checkout(c, m.accountId, [slot(currentMonth)]));
    // La lista sube entre abrir el cobro y pagarlo.
    await raise(c, 12_000n);
    await online(c, intents[0]!.id, PRICE);
    await online(c, intents[1]!.id, PRICE - 1n);
    const id = randomUUID();
    await online(c, intents[2]!.id, PRICE, id);
    await online(c, intents[2]!.id, PRICE, id, 'APPROVED', 1_000n);
    await issue(c, currentMonth);
    expect(await frozenCents(full.accountId)).toBe(2_000n);
    expect((await statement(c, full.accountId)).totals.debtCents).toBe(0n);
    expect(await frozenCents(short.accountId)).toBe(0n);
    expect(await frozenCents(refunded.accountId)).toBe(0n);
  });

  it('devolución después de emitir: se revierte el beneficio', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    const intent = await checkout(c, accountId, [slot(currentMonth)]);
    const id = randomUUID();
    await online(c, intent.id, PRICE, id);
    await raise(c, 12_000n);
    await issue(c, currentMonth);
    await online(c, intent.id, PRICE, id, 'APPROVED', 1_000n);
    expect(await frozenCents(accountId)).toBe(0n);
    // Sin beneficio se debe la suba (2.000) y lo devuelto, que deja de cubrir la cuota (1.000).
    expect((await statement(c, accountId)).totals).toMatchObject({ adjustedCents: 0n, debtCents: 3_000n });
    await online(c, intent.id, PRICE, id, 'REVERSED');
    expect((await statement(c, accountId)).totals).toMatchObject({ adjustedCents: 0n, debtCents: 12_000n, creditCents: 0n });
  });

  it('vale la regla vigente al pagar, apagada o encendida', T, async () => {
    const c = await club();
    const [before, after] = [await member(c), await member(c)];
    await pay(c, before.accountId, PRICE, [slot(currentMonth)]);
    const put = await c.api.put('/collection-rules', { freezeAdvancePrice: false }).expect(200);
    expect(put.body).toMatchObject({ freezeAdvancePrice: false, pendingAdvances: { keepPrice: 1, payDifference: 0 } });
    await pay(c, after.accountId, PRICE, [slot(currentMonth)]);
    await rules(c, true);
    await rules(c, false);
    await raise(c, 12_000n);
    await issue(c, currentMonth);
    expect((await statement(c, before.accountId)).totals.debtCents).toBe(0n);
    expect((await statement(c, after.accountId)).totals.debtCents).toBe(2_000n);
  });

  it('por disciplinas: congela la suba; perder la beca se cobra', T, async () => {
    const c = await club();
    const { accountId, personId } = await member(c);
    const { discipline, league } = await c.as(async (tx) => {
      const discipline = (await createDiscipline(tx, c.orgId, 'Fútbol', c.userId)).id;
      const league = (await createLeague(tx, c.orgId, discipline, 'Liga', c.userId)).id;
      const season = (await createSeason(tx, c.orgId, { year }, c.userId)).id;
      await addEquivalence(tx, c.orgId, league, season, { name: 'Sub', birthYearFrom: year - 12, birthYearTo: year - 12 }, c.userId);
      await confirmEquivalences(tx, c.orgId, league, season, c.userId);
      return { discipline, league };
    });
    const price = (amountCents: bigint) => c.as((tx) => setDisciplinePrice(tx, c.orgId, {
      categoryId: c.category, disciplineId: discipline, amountCents, validFrom: date(`${year}-01-01`),
    }, c.userId));
    await price(20_000n);
    await c.as(async (tx) => {
      await tx.person.update({ where: { id: personId, organizationId: c.orgId }, data: { birthDate: date(`${year - 12}-05-05`) } });
      await enroll(tx, c.orgId, personId, { disciplineId: discipline, leagueId: league, startedOn: date(`${year}-01-01`) }, c.userId);
    });
    const scholarship = await c.as((tx) => grantScholarship(tx, c.orgId, personId, {
      disciplineId: discipline, valueType: 'PERCENT', percentBp: 5000, validFrom: date(`${year}-01-01`), reason: 'Beca',
    }, c.userId));
    const fee = { ...slot(currentMonth), personId, disciplineId: discipline };
    await pay(c, accountId, 10_000n, [fee]);
    await price(30_000n);
    await c.as((tx) => revokeScholarship(tx, c.orgId, scholarship.id, c.userId));
    await c.as(async (tx) => {
      const period = await createBillingPeriod(tx, c.orgId, { year, month: currentMonth, dueDate: date(`${year}-${String(currentMonth).padStart(2, '0')}-10`) });
      await issueDisciplineFees(tx, c.orgId, period.id, null, c.userId);
    });
    // Hoy sin beca: 30.000; a la lista de cuando pagó, 20.000. Se congelan 10.000 y perder la beca se cobra.
    expect((await db.chargeAdjustment.findMany({ where: { ...freeze, organizationId: c.orgId } })).map((a) => a.amountCents)).toEqual([10_000n]);
    const s = await statement(c, accountId);
    const charge = s.charges.find((x) => x.disciplineId === discipline)!;
    expect(charge).toMatchObject({ amountCents: 30_000n, paidCents: 10_000n, outstandingCents: 10_000n });
  });

  it('por disciplinas, con el aviso después de emitir: cada cuota pagada antes conserva su precio', T, async () => {
    const c = await club();
    const { accountId, personId } = await member(c);
    const { discipline, price } = await c.as(async (tx) => {
      const discipline = (await createDiscipline(tx, c.orgId, 'Fútbol', c.userId)).id;
      const league = (await createLeague(tx, c.orgId, discipline, 'Liga', c.userId)).id;
      const season = (await createSeason(tx, c.orgId, { year }, c.userId)).id;
      await addEquivalence(tx, c.orgId, league, season, { name: 'Sub', birthYearFrom: year - 12, birthYearTo: year - 12 }, c.userId);
      await confirmEquivalences(tx, c.orgId, league, season, c.userId);
      await tx.person.update({ where: { id: personId, organizationId: c.orgId }, data: { birthDate: date(`${year - 12}-05-05`) } });
      await enroll(tx, c.orgId, personId, { disciplineId: discipline, leagueId: league, startedOn: date(`${year}-01-01`) }, c.userId);
      const price = (amountCents: bigint) => c.as((t) => setDisciplinePrice(t, c.orgId, {
        categoryId: c.category, disciplineId: discipline, amountCents, validFrom: date(`${year}-01-01`),
      }, c.userId));
      return { discipline, price };
    });
    await price(20_000n);
    const social = { ...slot(currentMonth), personId };
    const intent = await checkout(c, accountId, [social, { ...social, disciplineId: discipline }]);
    await price(30_000n);
    await newPrice(c, 11_000n);
    await c.as(async (tx) => {
      const period = await createBillingPeriod(tx, c.orgId, { year, month: currentMonth, dueDate: date(`${year}-${String(currentMonth).padStart(2, '0')}-10`) });
      await issueDisciplineFees(tx, c.orgId, period.id, null, c.userId);
    });
    // Aprobado antes de la emisión; el aviso se procesa ahora.
    const approvedAt = new Date(intent.createdAt.getTime() + 1);
    await c.as((tx) => applyProviderPayment(tx, c.orgId, payments, {
      id: randomUUID(), status: 'APPROVED', amountCents: intent.amountCents, refundedCents: 0n, currency: 'ARS',
      paidAt: approvedAt, approvedAt, externalReference: intent.id,
    }));
    expect((await db.chargeAdjustment.findMany({ where: { ...freeze, organizationId: c.orgId } })).map((a) => a.amountCents).sort())
      .toEqual([10_000n, 1_000n].sort());
    expect((await statement(c, accountId)).totals.debtCents).toBe(0n);
  });

  it('un socio sumado a la cuenta después de adelantar paga su parte: se congela solo lo adelantado', T, async () => {
    const c = await club();
    const { accountId } = await member(c);
    await pay(c, accountId, PRICE, [slot(currentMonth)]);
    await newPrice(c, 12_000n);
    await c.api.post(`/accounts/${accountId}/people`, {
      firstName: 'Beto', lastName: 'Adelanta', categoryId: c.category, dni: String(dni += 1), joinedOn: '2000-01-01',
    }).expect(201);
    await issue(c, currentMonth);
    expect((await db.chargeAdjustment.findMany({ where: { ...freeze, organizationId: c.orgId } })).map((a) => a.amountCents)).toEqual([2_000n]);
    expect((await statement(c, accountId)).totals.debtCents).toBe(12_000n);
  });

  it('una beca cargada después de adelantar rinde igual que con la lista pagada', T, async () => {
    const c = await club();
    const { accountId, personId } = await member(c);
    const discipline = await c.as(async (tx) => {
      const discipline = (await createDiscipline(tx, c.orgId, 'Fútbol', c.userId)).id;
      const league = (await createLeague(tx, c.orgId, discipline, 'Liga', c.userId)).id;
      const season = (await createSeason(tx, c.orgId, { year }, c.userId)).id;
      await addEquivalence(tx, c.orgId, league, season, { name: 'Sub', birthYearFrom: year - 12, birthYearTo: year - 12 }, c.userId);
      await confirmEquivalences(tx, c.orgId, league, season, c.userId);
      await tx.person.update({ where: { id: personId, organizationId: c.orgId }, data: { birthDate: date(`${year - 12}-05-05`) } });
      await enroll(tx, c.orgId, personId, { disciplineId: discipline, leagueId: league, startedOn: date(`${year}-01-01`) }, c.userId);
      return discipline;
    });
    const price = (amountCents: bigint) => c.as((tx) => setDisciplinePrice(tx, c.orgId, {
      categoryId: c.category, disciplineId: discipline, amountCents, validFrom: date(`${year}-01-01`),
    }, c.userId));
    await price(10_000n);
    await pay(c, accountId, 10_000n, [{ ...slot(currentMonth), personId, disciplineId: discipline }]);
    await price(12_000n);
    await c.as((tx) => grantScholarship(tx, c.orgId, personId, {
      disciplineId: discipline, valueType: 'PERCENT', percentBp: 5000, validFrom: date(`${year}-01-01`), reason: 'Beca',
    }, c.userId));
    await c.as(async (tx) => {
      const period = await createBillingPeriod(tx, c.orgId, { year, month: currentMonth, dueDate: date(`${year}-${String(currentMonth).padStart(2, '0')}-10`) });
      await issueDisciplineFees(tx, c.orgId, period.id, null, c.userId);
    });
    // Con la lista pagada habría costado 5.000: quedan 5.000 de lo adelantado, ni más ni menos.
    const s = await statement(c, accountId);
    expect((await db.chargeAdjustment.findMany({ where: { ...freeze, organizationId: c.orgId } })).map((a) => a.amountCents)).toEqual([1_000n]);
    expect(s.advances).toMatchObject([{ status: 'SURPLUS', heldCents: 5_000n }]);
  });

  it('el recibo del socio cuenta lo mismo que el del club, antes y después de emitir con suba', T, async () => {
    const c = await club();
    const { accountId, personId } = await member(c);
    const other = await member(c);
    const socio: TestUser = await createUser(tokens, 'socio');
    authUsers.push(socio.authUserId);
    const user = await db.user.create({ data: { authUserId: socio.authUserId, email: socio.email } });
    await db.personUserLink.create({ data: { organizationId: c.orgId, personId, userId: user.id, relation: 'TITULAR' } });
    const receipts = async (id = accountId) => (await apiAs(app, socio, c.orgId).get(`/me/accounts/${id}/payments`));
    await pay(c, accountId, PRICE, [slot(currentMonth)]);
    await pay(c, other.accountId, PRICE, [slot(currentMonth)]);
    const before = (await receipts()).body.payments;
    expect(before).toMatchObject([{ applied: [], creditCents: 0, bonuses: [], advances: [{ month: currentMonth, amountCents: 10_000, status: 'PENDING', priceFrozen: true }] }]);

    await raise(c, 12_000n);
    await issue(c, currentMonth);
    const [after] = (await receipts()).body.payments;
    expect(after).toMatchObject({
      creditCents: 0, applied: [{ amountCents: 10_000 }], bonuses: [{ amountCents: 2_000 }],
      advances: [{ month: currentMonth, amountCents: 10_000, status: 'APPLIED' }],
    });
    const club_ = (await c.api.get(`/payments/${after.id}/receipt`).expect(200)).body;
    expect(after.bonuses).toEqual(club_.bonuses);
    // Sin la cuenta ni quién lo cargó, y nada de otra familia.
    expect(Object.keys(after.advances[0])).not.toContain('accountId');
    expect(JSON.stringify(after)).not.toContain(c.userId);
    expect((await receipts(other.accountId)).status).toBe(404);

    // Al revertirse, el beneficio deja de figurar.
    await c.as((tx) => reverseManualPayment(tx, c.orgId, accountId, after.id, c.userId, 'Error'));
    expect((await receipts()).body.payments).toMatchObject([{ bonuses: [], advances: [] }]);
  });

  it.each([['antes de emitir', false], ['con el aviso después de emitir', true]])(
    'la deuda creció entre cotizar y pagar (%s): la cuota que quedó cubierta conserva su precio', T, async (_, late) => {
      const c = await club();
      const { accountId, personId } = await member(c);
      const discipline = await c.as(async (tx) => {
        const discipline = (await createDiscipline(tx, c.orgId, 'Fútbol', c.userId)).id;
        const league = (await createLeague(tx, c.orgId, discipline, 'Liga', c.userId)).id;
        const season = (await createSeason(tx, c.orgId, { year }, c.userId)).id;
        await addEquivalence(tx, c.orgId, league, season, { name: 'Sub', birthYearFrom: year - 12, birthYearTo: year - 12 }, c.userId);
        await confirmEquivalences(tx, c.orgId, league, season, c.userId);
        await tx.person.update({ where: { id: personId, organizationId: c.orgId }, data: { birthDate: date(`${year - 12}-05-05`) } });
        await enroll(tx, c.orgId, personId, { disciplineId: discipline, leagueId: league, startedOn: date(`${year}-01-01`) }, c.userId);
        return discipline;
      });
      const price = (amountCents: bigint) => c.as((tx) => setDisciplinePrice(tx, c.orgId, {
        categoryId: c.category, disciplineId: discipline, amountCents, validFrom: date(`${year}-01-01`),
      }, c.userId));
      await price(20_000n);
      const social = { ...slot(currentMonth), personId };
      const intent = await checkout(c, accountId, [social, { ...social, disciplineId: discipline }]);
      await c.as((tx) => createCharge(tx, c.orgId, {
        accountId, type: 'EXTRAORDINARY', concept: 'Recargo', amountCents: 700n, dueDate: date(`${year}-01-10`),
      }, c.userId));
      const approvedAt = (await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`)[0]!.now;
      const notice = () => c.as((tx) => applyProviderPayment(tx, c.orgId, payments, {
        id: randomUUID(), status: 'APPROVED', amountCents: intent.amountCents, refundedCents: 0n, currency: 'ARS',
        paidAt: approvedAt, approvedAt, externalReference: intent.id,
      }));
      const raiseAndIssue = async () => {
        await newPrice(c, 11_000n);
        await price(30_000n);
        await c.as(async (tx) => {
          const period = await createBillingPeriod(tx, c.orgId, { year, month: currentMonth, dueDate: date(`${year}-${String(currentMonth).padStart(2, '0')}-10`) });
          await issueDisciplineFees(tx, c.orgId, period.id, null, c.userId);
        });
      };
      for (const step of late ? [raiseAndIssue, notice] : [notice, raiseAndIssue]) await step();
      // La social entró entera y conserva el precio; la de fútbol es el faltante y se cobra al de hoy.
      expect((await db.chargeAdjustment.findMany({ where: { ...freeze, organizationId: c.orgId } })).map((a) => a.amountCents)).toEqual([1_000n]);
      expect((await statement(c, accountId)).totals.debtCents).toBe(30_000n - (30_000n - 700n - 10_000n));
      expect((await c.as((tx) => listPaymentReviews(tx, c.orgId))).excess).toMatchObject([{ reason: 'ADVANCE_SHORT', shortCents: 20_000n }]);
    });

  it('emisión que completa el mes: quien pagó antes de que se completara conserva el precio', T, async () => {
    const c = await club();
    const other = await member(c);
    const { accountId } = await member(c);
    const intent = await checkout(c, accountId, [slot(currentMonth)]);
    await newPrice(c, 12_000n);
    const issueFor = (id: string) => c.as(async (tx) => {
      const period = (await tx.billingPeriod.findFirst({ where: { organizationId: c.orgId, year, month: currentMonth } }))
        ?? await createBillingPeriod(tx, c.orgId, { year, month: currentMonth, dueDate: date(`${year}-${String(currentMonth).padStart(2, '0')}-10`) });
      const { items } = await previewFees(tx, c.orgId, period.id);
      await issueBillingPeriod(tx, c.orgId, period.id, items.filter((i) => i.accountId === id), c.userId);
    });
    await issueFor(other.accountId);
    // El mes ya figura emitido, pero la cuota de esta familia todavía no existe.
    const approvedAt = (await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`)[0]!.now;
    await issueFor(accountId);
    await c.as((tx) => applyProviderPayment(tx, c.orgId, payments, {
      id: randomUUID(), status: 'APPROVED', amountCents: PRICE, refundedCents: 0n, currency: 'ARS',
      paidAt: approvedAt, approvedAt, externalReference: intent.id,
    }));
    expect((await statement(c, accountId)).totals.debtCents).toBe(0n);
  });

  it('pantallas: la cuota congelada figura pagada en la libreta, los períodos cierran y el recibo del intento la cuenta', T, async () => {
    const c = await club();
    const { accountId, personId } = await member(c);
    const intent = await checkout(c, accountId, [slot(currentMonth)]);
    await online(c, intent.id, PRICE);
    const result = () => c.as((tx) => getIntentResult(tx, c.orgId, accountId, intent.id));
    // Antes de emitir lo reservado no está «a favor».
    expect((await result())!.receipt).toMatchObject({ creditCents: 0n, bonuses: [], advances: [{ heldCents: PRICE }] });
    await raise(c, 12_000n);
    await issue(c, currentMonth);
    expect((await result())!.receipt).toMatchObject({
      creditCents: 0n, refundedCents: 0n, bonuses: [{ amountCents: 2_000n }], advances: [{ status: 'APPLIED' }],
    });
    const libreta = await c.as((tx) => getAccountLibreta(tx, c.orgId, accountId, { year }));
    expect(libreta.totals).toMatchObject({ debtCents: 0n, overdueCents: 0n });
    const person = await c.as((tx) => getPersonLibreta(tx, c.orgId, personId, { year }));
    expect(person.totals).toMatchObject({ debtCents: 0n, overdueCents: 0n });
    const fee = [...(libreta.accountLine?.months ?? []), ...libreta.people.flatMap((x) => x.lines.flatMap((l) => l.months))]
      .find((m) => m.month === currentMonth);
    expect(fee).toMatchObject({ state: 'PAID' });
    const periods = await c.api.get('/billing-periods').expect(200);
    expect(periods.body.billingPeriods[0]).toMatchObject({ issuedCents: 10_000, collectedCents: 10_000, outstandingCents: 0 });
    expect((await c.api.get('/billing-periods/incomplete').expect(200)).body.incomplete).toEqual([]);
  });
});
