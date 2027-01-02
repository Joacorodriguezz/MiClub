import { randomBytes, randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import type { Services } from '../../config/services';
import { createCrypto } from '../../infrastructure/crypto/crypto';
import { withTenant } from '../../infrastructure/database/tenant';
import { drainJobs } from '../../infrastructure/jobs/queue';
import type { PaymentProvider, ProviderPayment } from '../../infrastructure/payments/provider';
import { createJobHandlers } from '../../jobs';
import { parseDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { adminClient, apiAs, createTokens, createUser, deleteOrganizations, runtimeClient, testDni, type TestUser } from '../../testing/helpers';
import { createBillingPeriod, issueBillingPeriod } from '../finance/billing-periods.service';
import { previewFees } from '../finance/fees.service';
import { lateFeeIdsToReview } from '../finance/late-fee-review';
import { applyLateFees } from '../finance/late-fees.service';
import { reconcile } from './reconcile.service';

/**
 * Adelantos con cambio de cuenta de cobro: la plata se sigue en cada paso. Billetera de prueba cuyos pagos son por
 * cuenta, como en un proveedor real.
 */
const db = adminClient();
const client = runtimeClient();
const crypto = createCrypto(randomBytes(32).toString('base64'))!;
const payments = new Map<string, Map<string, ProviderPayment>>();
let nextAccount = '';
const of = (account: string) => payments.get(account) ?? payments.set(account, new Map()).get(account)!;
const tokens = (providerUserId: string) => ({
  providerUserId, accessToken: 'ACCESS', refreshToken: null, expiresAt: new Date(Date.now() + 86400_000),
});
const wallet: PaymentProvider = {
  id: 'test_wallet', displayName: 'Billetera de prueba', referencePrefix: 'tw', webhookSlug: 'test-wallet',
  capabilities: { notifications: true, reconciliation: true },
  refreshBeforeMs: 60_000,
  authorizationUrl: (state) => `https://wallet.test/auth?state=${encodeURIComponent(state)}`,
  exchangeCode: async () => tokens(nextAccount),
  refresh: async () => { throw new Error('no se usa'); },
  createCheckout: async (_token, { intentId }) => ({ id: `w-${intentId}`, url: `https://wallet.test/pay/${intentId}` }),
  getPayment: async (_token, id, { accountId }) => of(accountId).get(id) ?? null,
  listPayments: async (_token, _since, { accountId }) => [...of(accountId).values()],
  readNotification: ({ body }) => ({
    kind: 'payment', topic: 'order', accountId: String(body.account), resourceId: String(body.id),
    eventKey: `${String(body.id)}:${String(body.status)}`,
  }),
};
const services: Services = {
  client, crypto, payments: wallet, ai: null, frontendUrl: 'https://miclub.test', wakeWorker: () => undefined,
};

let app: Express;
let keys: Awaited<ReturnType<typeof createTokens>>;
const orgIds: string[] = [];
const users: TestUser[] = [];
const [year, month] = todayInArgentina().split('-').map(Number) as [number, number];
const PRICE = 10_000;
const DEBT = 5_000;
const T = { timeout: 60_000 };

/* eslint-disable @typescript-eslint/no-explicit-any */
async function ok(pending: PromiseLike<{ status: number; body: any }>, status = 200): Promise<any> {
  const res = await pending;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

let events = 0;
/** Un aviso nuevo cada vez: el mismo pago puede avisar varias veces. */
const notify = async (account: string, id: string) => {
  events += 1;
  await ok(request(app).post('/api/v1/webhooks/test-wallet').send({ account, id, status: events }));
  await drainJobs(client, createJobHandlers(services));
};
const pay = (
  account: string, id: string, intent: { id: string }, amountCents: number,
  status: ProviderPayment['status'] = 'APPROVED', refundedCents = 0, approvedAt: Date | null = new Date(),
) => of(account).set(id, {
  id, status, amountCents: BigInt(amountCents), refundedCents: BigInt(refundedCents), currency: 'ARS', paidAt: approvedAt ?? new Date(),
  approvedAt, externalReference: intent.id,
});
/** El reloj de la base: con el que quedan fechados los cargos y la auditoría. */
const dbNow = async () => (await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`)[0]!.now;

/** Una socia que debe `DEBT` y paga desde su link la deuda más la cuota del mes adelantada, con la cuenta A. */
async function scenario({ fee: amount = PRICE, debt = DEBT } = {}) {
  // El límite de pedidos públicos es por proceso de la app: una por escenario.
  app = createApp({ auth: { runtimeClient: client, keys: keys.keys }, services });
  const [a, b] = [`a-${randomUUID()}`, `b-${randomUUID()}`];
  const owner = await createUser(keys, 'cambio');
  users.push(owner);
  const id = (await ok(apiAs(app, owner).post('/organizations', { name: 'Cambio' }), 201)).id as string;
  orgIds.push(id);
  const api = apiAs(app, owner, id);
  const { id: categoryId } = await ok(api.post('/categories', { name: 'Activo', amountCents: amount }), 201);
  const { id: accountId } = await ok(api.post('/accounts', {
    people: [{ firstName: 'Ana', lastName: 'Cambio', categoryId, dni: testDni() }],
  }), 201);
  // Sin deuda pedida igual se crea una, para tener el link, y se paga en efectivo antes de cobrar en línea.
  await ok(api.post(`/accounts/${accountId}/charges`, { type: 'REGISTRATION', concept: 'Inscripción', amountCents: debt || DEBT, dueDate: '2026-08-20' }), 201);
  const connect = async (next: string) => {
    nextAccount = next;
    const { url } = await ok(api.post('/payment-methods/test_wallet/connect?confirm=true'));
    await ok(api.post('/payment-methods/callback?confirm=true', { code: 'c', state: new URL(url).searchParams.get('state') }));
    await drainJobs(client, createJobHandlers(services));
  };
  await connect(a);
  const { messages } = await ok(api.post('/collection-messages', {}));
  const token = messages[0].link.split('/').at(-1) as string;
  if (!debt) {
    await ok(api.post(`/accounts/${accountId}/payments`, { amountCents: DEBT, method: 'CASH' }).set('Idempotency-Key', randomUUID()), 201);
  }
  const open = await ok(request(app).get(`/api/v1/public/pay/${token}`));
  const ref = open.advanceOptions.find((o: { month: number }) => o.month === month).ref as string;
  const { url } = await ok(request(app).post(`/api/v1/public/pay/${token}/checkout`).send({ advance: [ref] }));
  const intent = await db.paymentIntent.findFirstOrThrow({ where: { id: (url as string).split('/').at(-1)! } });
  expect(intent).toMatchObject({ amountCents: BigInt(debt + amount), providerUserId: a });
  // El club cambia de cuenta con el cobro abierto.
  await connect(b);

  const money = async () => {
    const s = await ok(api.get(`/accounts/${accountId}/statement`));
    return {
      debt: Number(s.totals.debtCents), credit: Number(s.totals.creditCents), reserved: Number(s.totals.advanceCents),
      advances: (s.advances as { status: string }[]).map((x) => x.status),
    };
  };
  const issue = () => withTenant(id, async (tx) => {
    const period = await createBillingPeriod(tx, id, {
      year, month, dueDate: parseDateOnly(`${year}-${String(month).padStart(2, '0')}-10`, 'fecha'),
    });
    const { items } = await previewFees(tx, id, period.id);
    await issueBillingPeriod(tx, id, period.id, items, null);
  }, client, { timeoutMs: 30_000 });
  const payment = (externalId: string) => db.payment.findFirstOrThrow({ where: { organizationId: id, externalReference: `tw:${externalId}` } });
  const receipt = async (externalId: string) => ok(api.get(`/payments/${(await payment(externalId)).id}/receipt`));
  const reviews = async () => (await ok(api.get('/payments/review'))).excess;
  const count = () => db.payment.count({ where: { organizationId: id } });
  // Rige desde hoy, igual que el precio inicial: con una fecha anterior, del 2 al 10 del mes ganaba el inicial.
  const price = (amountCents: number) => ok(api.post(`/categories/${categoryId}/prices`, { amountCents }), 201);
  const freeze = (on: boolean) => ok(api.put('/collection-rules', { freezeAdvancePrice: on }));
  /** La cuota del mes: estado, monto y lo que se le bonificó por precio congelado. */
  const fee = async () => {
    const charge = await db.charge.findFirstOrThrow({ where: { organizationId: id, type: 'FEE' }, include: { adjustments: true } });
    const listed = (await ok(api.get(`/accounts/${accountId}/statement`))).charges.find((c: { id: string }) => c.id === charge.id);
    return {
      status: listed.status as string, outstanding: Number(listed.outstandingCents),
      frozen: charge.adjustments.filter((x) => x.kind === 'PRICE_FREEZE').map((x) => Number(x.amountCents)),
    };
  };
  return { id, a, b, token, intent, money, issue, payment, receipt, reviews, count, api, accountId, price, freeze, fee };
}

beforeAll(async () => {
  keys = await createTokens();
  app = createApp({ auth: { runtimeClient: client, keys: keys.keys }, services });
});

afterAll(async () => {
  await deleteOrganizations(db, orgIds);
  await db.user.deleteMany({ where: { authUserId: { in: users.map((u) => u.authUserId) } } });
  await Promise.all([db.$disconnect(), client.$disconnect()]);
});

describe('adelanto pagado en línea con cambio de cuenta', () => {
  it('aviso tardío y repetido, mismo link dos veces, devoluciones, conciliación, emisión y recibo', T, async () => {
    const s = await scenario();
    const [first, second] = [randomUUID(), randomUUID()];
    expect(await s.money()).toEqual({ debt: DEBT, credit: 0, reserved: 0, advances: [] });

    // El aviso de la cuenta anterior llega después del cambio.
    pay(s.a, first, s.intent, DEBT + PRICE);
    await notify(s.a, first);
    const paid = { debt: 0, credit: PRICE, reserved: PRICE, advances: ['PENDING'] };
    expect(await s.money()).toEqual(paid);
    await notify(s.a, first);
    expect(await s.money()).toEqual(paid);
    expect(await s.count()).toBe(1);

    // El mismo link pagado otra vez: entra la plata, no se reserva de nuevo el mes y queda para revisar.
    pay(s.a, second, s.intent, DEBT + PRICE);
    await notify(s.a, second);
    expect(await s.money()).toEqual({ ...paid, credit: PRICE + DEBT + PRICE });
    expect(await s.reviews()).toMatchObject([{ reason: 'ONLINE_EXCESS', excessCents: DEBT + PRICE, shortCents: 0, refundedCents: 0 }]);

    // Devolución parcial del repetido, avisada dos veces.
    pay(s.a, second, s.intent, DEBT + PRICE, 'APPROVED', 4_000);
    await notify(s.a, second);
    await notify(s.a, second);
    expect(await s.money()).toEqual({ ...paid, credit: PRICE + DEBT + PRICE - 4_000 });
    expect(await s.reviews()).toMatchObject([{ excessCents: DEBT + PRICE - 4_000, refundedCents: 4_000 }]);

    // Y después total: queda solo el primer pago.
    pay(s.a, second, s.intent, DEBT + PRICE, 'REVERSED');
    await notify(s.a, second);
    expect(await s.money()).toEqual(paid);
    expect(await s.reviews()).toEqual([]);

    await reconcile(services, s.id);
    await reconcile(services, s.id);
    expect(await s.money()).toEqual(paid);
    expect(await s.count()).toBe(2);

    await s.issue();
    expect(await s.money()).toEqual({ debt: 0, credit: 0, reserved: 0, advances: ['APPLIED'] });
    const receipt = await s.receipt(first);
    expect(receipt).toMatchObject({ amountCents: DEBT + PRICE, refundedCents: 0, creditCents: 0, reversal: null });
    expect(receipt.applied.map((l: { amountCents: number }) => Number(l.amountCents)).sort()).toEqual([DEBT, PRICE].sort());
    expect(await s.receipt(second)).toMatchObject({ creditCents: 0 });
  });

  it('devolución parcial del pago del adelanto: se libera, lo devuelto no paga el mes; total: vuelve la deuda', T, async () => {
    const s = await scenario();
    const id = randomUUID();
    pay(s.a, id, s.intent, DEBT + PRICE);
    await notify(s.a, id);
    pay(s.a, id, s.intent, DEBT + PRICE, 'APPROVED', 4_000);
    await reconcile(services, s.id);
    expect(await s.money()).toEqual({ debt: 0, credit: PRICE - 4_000, reserved: 0, advances: ['RELEASED'] });
    expect(await s.reviews()).toMatchObject([{ reason: 'PARTIAL_REFUND', excessCents: PRICE - 4_000, refundedCents: 4_000 }]);

    await s.issue();
    expect(await s.money()).toEqual({ debt: 4_000, credit: 0, reserved: 0, advances: ['RELEASED'] });
    expect(await s.receipt(id)).toMatchObject({ refundedCents: 4_000, creditCents: 0 });

    pay(s.a, id, s.intent, DEBT + PRICE, 'REVERSED');
    await notify(s.a, id);
    expect(await s.money()).toEqual({ debt: DEBT + PRICE, credit: 0, reserved: 0, advances: [] });
    expect(await s.count()).toBe(1);
  });
});

describe('el aviso llega después de emitida la cuota', () => {
  const RAISED = 12_000;
  const RISE = RAISED - PRICE;
  const settled = { debt: 0, credit: 0, reserved: 0, advances: ['APPLIED'] };
  type Scenario = Awaited<ReturnType<typeof scenario>>;
  /** Paga, sube el precio y se emite el mes antes de que llegue el aviso. */
  const lateNotice = async (s: Scenario, id: string, newPrice = RAISED) => {
    const approvedAt = await dbNow();
    pay(s.a, id, s.intent, DEBT + PRICE, 'APPROVED', 0, approvedAt);
    await s.price(newPrice);
    await s.issue();
    return approvedAt;
  };

  it('pagó antes: conserva el precio, sin revisión, aunque el aviso se repita y también concilie', T, async () => {
    const s = await scenario();
    const id = randomUUID();
    await lateNotice(s, id);
    expect(await s.fee()).toEqual({ status: 'PENDING', outstanding: RAISED, frozen: [] });
    await Promise.all([notify(s.a, id), reconcile(services, s.id)]);
    await notify(s.a, id);
    await reconcile(services, s.id);
    expect(await s.fee()).toEqual({ status: 'PAID', outstanding: 0, frozen: [RISE] });
    expect(await s.money()).toEqual(settled);
    expect(await s.reviews()).toEqual([]);
    expect(await s.count()).toBe(1);
  });

  it('conciliación a la vez que la emisión: en cualquier orden, una sola bonificación', T, async () => {
    const s = await scenario();
    const id = randomUUID();
    pay(s.a, id, s.intent, DEBT + PRICE, 'APPROVED', 0, await dbNow());
    await s.price(RAISED);
    await Promise.all([s.issue(), reconcile(services, s.id)]);
    expect(await s.fee()).toEqual({ status: 'PAID', outstanding: 0, frozen: [RISE] });
    expect(await s.money()).toEqual(settled);
  });

  it('pagó después de emitida: paga la diferencia', T, async () => {
    const s = await scenario();
    const id = randomUUID();
    await s.price(RAISED);
    await s.issue();
    pay(s.a, id, s.intent, DEBT + PRICE, 'APPROVED', 0, await dbNow());
    await notify(s.a, id);
    expect(await s.fee()).toEqual({ status: 'PARTIAL', outstanding: RISE, frozen: [] });
    expect(await s.reviews()).toMatchObject([{ reason: 'ADVANCE_SHORT' }]);
  });

  it('bajó el precio: sin bonificación y lo que sobra queda para decidir', T, async () => {
    const s = await scenario();
    const id = randomUUID();
    await lateNotice(s, id, 8_000);
    await notify(s.a, id);
    expect(await s.fee()).toEqual({ status: 'PAID', outstanding: 0, frozen: [] });
    expect(await s.money()).toMatchObject({ debt: 0, advances: ['SURPLUS'] });
  });

  it('vale la regla que regía al pagar, no la de cuando llega el aviso', T, async () => {
    const off = await scenario();
    await off.freeze(false);
    const first = randomUUID();
    await lateNotice(off, first);
    await off.freeze(true);
    await notify(off.a, first);
    expect(await off.fee()).toEqual({ status: 'PARTIAL', outstanding: RISE, frozen: [] });

    const on = await scenario();
    const second = randomUUID();
    await lateNotice(on, second);
    await on.freeze(false);
    await notify(on.a, second);
    expect(await on.fee()).toEqual({ status: 'PAID', outstanding: 0, frozen: [RISE] });

    // Lo mismo si el mes todavía no se emitió cuando llega el aviso.
    const pending = await scenario();
    const third = randomUUID();
    pay(pending.a, third, pending.intent, DEBT + PRICE, 'APPROVED', 0, await dbNow());
    await pending.freeze(false);
    await notify(pending.a, third);
    await pending.price(RAISED);
    await pending.issue();
    expect(await pending.fee()).toEqual({ status: 'PAID', outstanding: 0, frozen: [RISE] });
  });

  it('la devolución deshace la bonificación con su contraasiento; si ya venía devuelto en parte, no la hay', T, async () => {
    const s = await scenario();
    const id = randomUUID();
    const approvedAt = await lateNotice(s, id);
    await notify(s.a, id);
    pay(s.a, id, s.intent, DEBT + PRICE, 'REVERSED', 0, approvedAt);
    await notify(s.a, id);
    expect(await s.fee()).toEqual({ status: 'PENDING', outstanding: RAISED, frozen: [RISE, -RISE] });
    expect(await s.money()).toMatchObject({ debt: DEBT + RAISED, reserved: 0 });

    const partial = await scenario();
    const other = randomUUID();
    const at = await lateNotice(partial, other);
    pay(partial.a, other, partial.intent, DEBT + PRICE, 'APPROVED', 4_000, at);
    await notify(partial.a, other);
    expect((await partial.fee()).frozen).toEqual([]);
    expect(await partial.money()).toMatchObject({ debt: RAISED - (PRICE - 4_000) });
  });

  it('la cuota ya pagada por otra vía no se bonifica y la plata queda para revisar', T, async () => {
    const s = await scenario();
    const id = randomUUID();
    await lateNotice(s, id);
    await ok(s.api.post(`/accounts/${s.accountId}/payments`, { amountCents: DEBT + RAISED, method: 'CASH', externalReference: 'caja-1' }), 201);
    await notify(s.a, id);
    expect(await s.fee()).toEqual({ status: 'PAID', outstanding: 0, frozen: [] });
    expect(await s.money()).toMatchObject({ debt: 0, credit: DEBT + PRICE });
    expect(await s.reviews()).not.toEqual([]);
  });

  it('el recargo generado mientras no llegaba el aviso no se lleva la plata y queda para revisar', T, async () => {
    const s = await scenario();
    const id = randomUUID();
    await ok(s.api.put('/collection-rules', { lateFee: { enabled: true, type: 'FIXED', fixedCents: 700, daysAfterDue: 1 } }));
    await db.collectionRules.update({ where: { organizationId: s.id }, data: { lateFeeEnabledOn: parseDateOnly(`${year}-01-01`, 'fecha') } });
    await lateNotice(s, id);
    const later = `${year + 1}-02-01`;
    await withTenant(s.id, (tx) => applyLateFees(tx, s.id, later), client);
    await notify(s.a, id);
    expect(await s.fee()).toEqual({ status: 'PAID', outstanding: 0, frozen: [RISE] });
    const lateFee = await db.charge.findFirstOrThrow({ where: { organizationId: s.id, type: 'LATE_FEE', sourceChargeId: { not: null } } });
    expect(await withTenant(s.id, (tx) => lateFeeIdsToReview(tx, s.id), client)).toContain(lateFee.id);
  });

  it('aprobado mientras la emisión estaba en curso: cuenta como anterior', T, async () => {
    const s = await scenario();
    const id = randomUUID();
    await s.price(RAISED);
    await s.issue();
    // Después de que la emisión empezó (así queda fechada la cuota) y antes de que terminara.
    const { createdAt } = await db.charge.findFirstOrThrow({ where: { organizationId: s.id, type: 'FEE' } });
    pay(s.a, id, s.intent, DEBT + PRICE, 'APPROVED', 0, new Date(createdAt.getTime() + 1));
    await notify(s.a, id);
    expect(await s.fee()).toEqual({ status: 'PAID', outstanding: 0, frozen: [RISE] });
    // La marca interna no aparece en la actividad del club.
    const actions = (await ok(s.api.get('/audit-logs?limit=100'))).entries.map((e: { action: string }) => e.action);
    expect(actions).not.toContain('issue-finished');
  });

  it('sin fecha de aprobación: se acredita sin congelar y, con una suba en juego, queda para revisar', T, async () => {
    const issued = await scenario();
    const first = randomUUID();
    await lateNotice(issued, first);
    pay(issued.a, first, issued.intent, DEBT + PRICE, 'APPROVED', 0, null);
    await notify(issued.a, first);
    expect(await issued.fee()).toEqual({ status: 'PARTIAL', outstanding: RISE, frozen: [] });
    expect(await issued.reviews()).toMatchObject([{ reason: 'PRICE_UNCONFIRMED', riseCents: RISE, shortCents: 0 }]);

    const pending = await scenario();
    const second = randomUUID();
    await pending.price(RAISED);
    pay(pending.a, second, pending.intent, DEBT + PRICE, 'APPROVED', 0, null);
    await notify(pending.a, second);
    expect(await pending.money()).toMatchObject({ debt: 0, reserved: PRICE });
    expect(await pending.reviews()).toMatchObject([{ reason: 'PRICE_UNCONFIRMED', riseCents: RISE }]);
    await pending.issue();
    expect(await pending.fee()).toEqual({ status: 'PARTIAL', outstanding: RISE, frozen: [] });

    const same = await scenario();
    const third = randomUUID();
    pay(same.a, third, same.intent, DEBT + PRICE, 'APPROVED', 0, null);
    await notify(same.a, third);
    expect(await same.reviews()).toEqual([]);
  });

  it('una fecha futura vale como ahora: se acredita igual', T, async () => {
    const s = await scenario();
    const id = randomUUID();
    pay(s.a, id, s.intent, DEBT + PRICE, 'APPROVED', 0, new Date(Date.now() + 86400_000));
    await notify(s.a, id);
    expect((await s.payment(id)).paidAt.getTime()).toBeLessThanOrEqual(Date.now());
    await s.price(RAISED);
    await s.issue();
    expect(await s.fee()).toEqual({ status: 'PAID', outstanding: 0, frozen: [RISE] });
  });
});

describe('devolver un pago del que colgaba algo', () => {
  /** Lo que entró y no se devolvió está aplicado o a favor; lo cobrado está ajustado, aplicado o debido. */
  async function closes(s: Awaited<ReturnType<typeof scenario>>) {
    const where = { organizationId: s.id };
    const live = { ...where, payment: { reversal: null } };
    const total = async (x: Promise<{ _sum: { amountCents: bigint | null } }>) => Number((await x)._sum.amountCents ?? 0n);
    const [paid, refunded, applied, charged, adjusted] = await Promise.all([
      total(db.payment.aggregate({ where: { ...where, reversal: null }, _sum: { amountCents: true } })),
      total(db.paymentRefund.aggregate({ where: live, _sum: { amountCents: true } })),
      total(db.paymentAllocation.aggregate({ where: live, _sum: { amountCents: true } })),
      total(db.charge.aggregate({ where, _sum: { amountCents: true } })),
      total(db.chargeAdjustment.aggregate({ where, _sum: { amountCents: true } })),
    ]);
    const money = await s.money();
    expect(paid - refunded - applied - money.credit).toBe(0);
    expect(charged - adjusted - applied - money.debt).toBe(0);
  }

  /** El mismo cobro de una cuota de 10.000 pagado dos veces, y después la lista sube a 12.000. */
  async function twice(when: 'before' | 'after') {
    const s = await scenario({ debt: 0 });
    await s.freeze(true);
    // El precio se congela si el cobro se cotizó con la opción encendida: se vuelve a generar.
    const { token } = s;
    const open = await ok(request(app).get(`/api/v1/public/pay/${token}`));
    const ref = open.advanceOptions.find((o: { month: number }) => o.month === month).ref as string;
    const { url } = await ok(request(app).post(`/api/v1/public/pay/${token}/checkout`).send({ advance: [ref] }));
    const intent = { id: (url as string).split('/').at(-1)! };
    const account = (await db.paymentIntent.findFirstOrThrow({ where: { id: intent.id } })).providerUserId!;
    const [first, second] = [randomUUID(), randomUUID()];
    for (const id of [first, second]) {
      pay(account, id, intent, PRICE);
      await notify(account, id);
    }
    await s.price(12_000);
    if (when === 'after') await s.issue();
    return { s, account, intent, first, second };
  }

  const covered = { status: 'PAID', outstanding: 0 };

  /**
   * Cuota de 6.000 y deuda de 4.000, el cobro de 10.000 pagado dos veces. El segundo usa 4.000 en otra deuda y le
   * devuelven una parte, lo que libera su adelanto; un tercero mantiene el cobro cubierto. Se devuelve el primero.
   */
  for (const [name, part, third, heirs] of [
    ['hereda aunque ya hubiera tenido un adelanto liberado', 1_000, 1_000, true],
    ['nadie puede heredar: la devolución se registra igual y queda para revisar', 5_000, 5_000, false],
  ] as const) {
    it(`devolución del primero con el adelanto del segundo liberado: ${name}`, T, async () => {
      const s = await scenario({ fee: 6_000, debt: 4_000 });
      const [first, second, last] = [randomUUID(), randomUUID(), randomUUID()];
      for (const id of [first, second]) {
        pay(s.a, id, s.intent, 10_000);
        await notify(s.a, id);
      }
      await ok(s.api.post(`/accounts/${s.accountId}/charges`, { type: 'REGISTRATION', concept: 'Indumentaria', amountCents: 4_000, dueDate: '2026-08-20' }), 201);
      pay(s.a, second, s.intent, 10_000, 'APPROVED', part);
      await notify(s.a, second);
      pay(s.a, last, s.intent, third);
      await notify(s.a, last);

      pay(s.a, first, s.intent, 10_000, 'REVERSED');
      await notify(s.a, first);
      await notify(s.a, first);
      await reconcile(services, s.id);

      expect(await db.paymentReversal.count({ where: { paymentId: (await s.payment(first)).id } })).toBe(1);
      expect((await s.money()).reserved).toBe(heirs ? 6_000 : 0);
      const lost = (await s.reviews()).filter((r: { shortCents: number }) => Number(r.shortCents) > 0);
      expect(lost.map((r: { shortCents: number }) => Number(r.shortCents))).toEqual(heirs ? [] : [6_000]);
      await closes(s);
      await s.issue();
      await closes(s);
    });
  }

  for (const count of [1, 2]) {
    it(`${count} adelanto(s) que nadie hereda sobre un pago con una revisión sin resolver: se suman, una sola vez`, T, async () => {
      const s = await scenario({ fee: 6_000, debt: 0 });
      // Dos adelantos en el mismo mes, sea cual sea la fecha: con disciplinas hay una cuota social por persona.
      if (count === 2) {
        const { categoryId } = await db.person.findFirstOrThrow({ where: { organizationId: s.id } });
        await ok(s.api.post('/disciplines', { name: 'Vóley' }), 201);
        await ok(s.api.post(`/accounts/${s.accountId}/people`, { firstName: 'Beto', lastName: 'Cambio', categoryId, dni: testDni() }), 201);
      }
      const open = await ok(request(app).get(`/api/v1/public/pay/${s.token}`));
      const advance = open.advanceOptions.filter((o: { month: number }) => o.month === month).map((o: { ref: string }) => o.ref);
      expect(advance).toHaveLength(count);
      const { url } = await ok(request(app).post(`/api/v1/public/pay/${s.token}/checkout`).send({ advance }));
      const intent = { id: (url as string).split('/').at(-1)! };
      const account = (await db.paymentIntent.findFirstOrThrow({ where: { id: intent.id } })).providerUserId!;
      const total = 6_000 * count;
      const [first, second] = [randomUUID(), randomUUID()];
      for (const id of [first, second]) {
        pay(account, id, intent, total);
        await notify(account, id);
      }
      // Al segundo le queda menos que una cuota; otros dos, tampoco enteros, mantienen el cobro cubierto.
      pay(account, second, intent, total, 'APPROVED', total - 5_000);
      await notify(account, second);
      for (const id of [randomUUID(), randomUUID()]) {
        pay(account, id, intent, (total - 5_000) / 2);
        await notify(account, id);
      }
      const pending = (await s.reviews()).find((r: { refundedCents: number }) => Number(r.refundedCents) > 0);

      // Devuelto entero en partes y después informado como reverso: el traspaso corre dos veces.
      pay(account, first, intent, total, 'APPROVED', total);
      await notify(account, first);
      await notify(account, first);
      pay(account, first, intent, total, 'REVERSED');
      await notify(account, first);
      await notify(account, first);
      await reconcile(services, s.id);

      const after = (await s.reviews()).find((r: { paymentId: string }) => r.paymentId === pending.paymentId);
      expect(after.reason).toBe(pending.reason);
      expect(Number(after.shortCents)).toBe(total);
      expect(Number(after.refundedCents)).toBe(total - 5_000);
      await closes(s);
    });
  }

  for (const when of ['before', 'after'] as const) {
    for (const how of ['aviso', 'conciliación', 'a mano'] as const) {
      it(`doble pago, se devuelve el primero por ${how} (${when === 'before' ? 'antes' : 'después'} de emitir)`, T, async () => {
        const { s, account, intent, first, second } = await twice(when);
        if (how === 'a mano') {
          const { id } = await s.payment(first);
          await ok(s.api.post(`/accounts/${s.accountId}/payments/${id}/refund`, { reason: 'Se pagó dos veces', repeated: true }));
        } else {
          pay(account, first, intent, PRICE, 'REVERSED');
          if (how === 'aviso') await Promise.all([notify(account, first), notify(account, first), reconcile(services, s.id)]);
          else await Promise.all([reconcile(services, s.id), reconcile(services, s.id)]);
        }
        pay(account, first, intent, PRICE, 'REVERSED');
        await notify(account, first);
        await reconcile(services, s.id);
        if (when === 'before') {
          expect(await s.money()).toMatchObject({ debt: 0, credit: PRICE, reserved: PRICE });
          await s.issue();
        }
        expect(await s.fee()).toMatchObject(covered);
        expect((await s.fee()).frozen.reduce((a, b) => a + b, 0)).toBe(2_000);
        expect(await s.money()).toMatchObject({ debt: 0, credit: 0, reserved: 0 });
        await closes(s);

        // Devuelto también el segundo, no queda ninguno: se pierde el beneficio.
        pay(account, second, intent, PRICE, 'REVERSED');
        await notify(account, second);
        expect(await s.money()).toMatchObject({ debt: 12_000, credit: 0 });
        await closes(s);
      });
    }

    for (const total of ['reverso', 'última parte'] as const) {
      it(`doble pago, el primero se devuelve en dos partes, por ${total} (${when === 'before' ? 'antes' : 'después'} de emitir)`, T, async () => {
        const { s, account, intent, first } = await twice(when);
        pay(account, first, intent, PRICE, 'APPROVED', 1_000);
        await notify(account, first);
        await closes(s);
        if (total === 'reverso') pay(account, first, intent, PRICE, 'REVERSED');
        else pay(account, first, intent, PRICE, 'APPROVED', PRICE);
        await Promise.all([notify(account, first), reconcile(services, s.id)]);
        await reconcile(services, s.id);
        if (when === 'before') await s.issue();
        expect(await s.fee()).toMatchObject(covered);
        expect((await s.fee()).frozen.reduce((a, b) => a + b, 0)).toBe(2_000);
        expect(await s.money()).toMatchObject({ debt: 0, credit: 0, reserved: 0 });
        await closes(s);
      });
    }

    it(`parciales sucesivas y después total sobre el mismo pago (${when === 'before' ? 'antes' : 'después'} de emitir)`, T, async () => {
      const s = await scenario({ fee: 70_500, debt: 0 });
      const id = randomUUID();
      pay(s.a, id, s.intent, 70_500);
      await notify(s.a, id);
      if (when === 'after') await s.issue();
      for (const refunded of [500, 20_000]) {
        pay(s.a, id, s.intent, 70_500, 'APPROVED', refunded);
        await notify(s.a, id);
        await notify(s.a, id);
        if (when === 'before' && refunded === 500) await s.issue();
        expect(await s.money()).toMatchObject({ debt: refunded, credit: 0, reserved: 0 });
        expect((await s.receipt(id)).refundedCents).toBe(refunded);
        await closes(s);
      }
      pay(s.a, id, s.intent, 70_500, 'REVERSED');
      await notify(s.a, id);
      await reconcile(services, s.id);
      expect(await s.money()).toMatchObject({ debt: 70_500, credit: 0, reserved: 0 });
      expect(await s.receipt(id)).toMatchObject({ refundedCents: 20_000, creditCents: 0, reversal: { reason: expect.any(String) } });
      await closes(s);
      // Los contraasientos quedan: nada se edita.
      const rows = await db.paymentAllocation.findMany({ where: { organizationId: s.id, paymentId: (await s.payment(id)).id } });
      expect(rows.filter((r) => r.amountCents < 0n).length).toBeGreaterThan(0);
    });

    it(`la base no deja desaplicar lo que no se devolvió, después de heredar (${when === 'before' ? 'antes' : 'después'} de emitir)`, T, async () => {
      const { s, account, intent, first, second } = await twice(when);
      const third = randomUUID();
      pay(account, third, intent, PRICE);
      await notify(account, third);
      pay(account, first, intent, PRICE, 'REVERSED');
      await notify(account, first);
      if (when === 'before') await s.issue();
      await ok(s.api.post(`/accounts/${s.accountId}/charges`, { type: 'EXTRAORDINARY', concept: 'Rifa', amountCents: PRICE, dueDate: '2030-01-10' }), 201);
      const applied = async (externalId: string, type: 'FEE' | 'EXTRAORDINARY') => (await db.paymentAllocation.aggregate({
        where: { paymentId: (await s.payment(externalId)).id, charge: { type } }, _sum: { amountCents: true },
      }))._sum.amountCents;
      // La cuota la paga el que heredó; la rifa, el otro.
      expect([await applied(second, 'FEE'), await applied(third, 'EXTRAORDINARY')]).toEqual([BigInt(PRICE), BigInt(PRICE)]);
      const insert = async (externalId: string, type: 'FEE' | 'EXTRAORDINARY') => {
        const { id: paymentId } = await s.payment(externalId);
        const charge = await db.charge.findFirstOrThrow({ where: { organizationId: s.id, type } });
        return withTenant(s.id, (tx) => tx.paymentAllocation.create({
          data: { organizationId: s.id, paymentId, chargeId: charge.id, amountCents: -BigInt(PRICE) },
        }), client);
      };
      await expect(insert(third, 'EXTRAORDINARY')).rejects.toThrow(/desaplicar/);
      await expect(insert(second, 'EXTRAORDINARY')).rejects.toThrow(/desaplicar/);
      await expect(insert(third, 'FEE')).rejects.toThrow(/desaplicar/);
    });

    it(`parcial de un pago aplicado, con otro a favor (${when === 'before' ? 'antes' : 'después'} de emitir)`, T, async () => {
      const s = await scenario({ fee: 70_500, debt: 0 });
      const [first, second] = [randomUUID(), randomUUID()];
      for (const id of [first, second]) {
        pay(s.a, id, s.intent, 70_500);
        await notify(s.a, id);
      }
      if (when === 'after') await s.issue();
      pay(s.a, first, s.intent, 70_500, 'APPROVED', 20_000);
      await Promise.all([notify(s.a, first), notify(s.a, first), reconcile(services, s.id)]);
      await reconcile(services, s.id);
      if (when === 'before') await s.issue();
      expect(await s.money()).toMatchObject({ debt: 0, credit: 50_500, reserved: 0 });
      await closes(s);
      expect(await s.reviews()).toEqual(expect.arrayContaining([expect.objectContaining({ refundedCents: 20_000 })]));

      // Sin saldo a favor con qué cubrirlo, lo devuelto vuelve a deberse.
      pay(s.a, second, s.intent, 70_500, 'REVERSED');
      await notify(s.a, second);
      expect(await s.money()).toMatchObject({ debt: 20_000, credit: 0 });
      await closes(s);
    });
  }
});
