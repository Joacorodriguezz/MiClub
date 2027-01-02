import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import type { Services } from './config/services';
import { createCrypto } from './infrastructure/crypto/crypto';
import { withTenant } from './infrastructure/database/tenant';
import { drainJobs } from './infrastructure/jobs/queue';
import { MERCADO_PAGO } from './infrastructure/payments/info';
import { readNotification } from './infrastructure/payments/mercadopago';
import { type PaymentProvider, ProviderAuthError, type ProviderPayment } from './infrastructure/payments/provider';
import { createJobHandlers } from './jobs';
import type { AiProvider } from './modules/ai/provider';
import { reconcile } from './modules/payments/reconcile.service';
import { adminClient, apiAs, createTokens, createUser, deleteOrganizations, runtimeClient, type TestUser } from './testing/helpers';

/**
 * El recorrido del MVP (docs/03) por HTTP contra un Postgres real, con Mercado Pago y la
 * IA simulados. Los `it` corren en orden y comparten el estado del club A.
 */
const db = adminClient();
const client = runtimeClient();
const WEBHOOK_SECRET = 'secreto-webhook';

// --- Dobles ---
const remote = new Map<string, ProviderPayment>();
const provider = { user: `mp-${randomUUID()}`, revoked: false, checkouts: [] as string[], returnUrl: '' };
const payments: PaymentProvider = {
  ...MERCADO_PAGO,
  capabilities: { notifications: true, reconciliation: true },
  refreshBeforeMs: 15 * 86400_000,
  authorizationUrl: (state) => `https://mp.test/auth?state=${encodeURIComponent(state)}`,
  exchangeCode: async () => ({
    providerUserId: provider.user, accessToken: 'ACCESS', refreshToken: 'REFRESH', expiresAt: new Date(Date.now() + 180 * 86400_000),
  }),
  refresh: async () => {
    throw new ProviderAuthError('revocado');
  },
  createCheckout: async (token, { intentId, returnUrl }) => {
    expect(token).toBe('ACCESS');
    provider.checkouts.push(intentId);
    provider.returnUrl = returnUrl;
    return { id: `pref-${intentId}`, url: `https://mp.test/pay/${intentId}` };
  },
  getPayment: async (_token, id) => {
    if (provider.revoked) throw new ProviderAuthError('revocado');
    return remote.get(id) ?? null;
  },
  listPayments: async () => [...remote.values()],
  readNotification: (input) => readNotification(WEBHOOK_SECRET, input),
};
const aiInputs: string[] = [];
let aiValue: unknown = null;
const ai: AiProvider = {
  name: 'claude',
  model: 'falso',
  complete: async ({ messages }) => {
    // Solo el primer intento: el reintento con la salida inválida repite el mismo input.
    if (messages.length === 1) aiInputs.push(messages[0]!.content);
    return {
      text: JSON.stringify(aiValue), truncated: false, refused: false, inputTokens: 100, outputTokens: 10, cachedInputTokens: 0,
    };
  },
};

let services: Services;
let app: Express;
let owner: TestUser;
let other: TestUser;
let admin: TestUser;
let orgA: string;
let orgB: string;
let club: ReturnType<typeof apiAs>;
const runJobs = () => drainJobs(client, createJobHandlers(services));

// El cuerpo de las respuestas es JSON sin tipar: el test lo recorre por propiedad.
/* eslint-disable @typescript-eslint/no-explicit-any */
async function ok<T extends { status: number; body: any }>(pending: PromiseLike<T>, status = 200): Promise<any> {
  const res = await pending;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

function notify(paymentId: string, overrides: { id?: string; secret?: string } = {}) {
  const ts = '1700000000';
  // Cada entrega de Mercado Pago tiene su propio `x-request-id`, que va firmado.
  const requestId = encodeURIComponent(overrides.id ?? 'req');
  const v1 = createHmac('sha256', overrides.secret ?? WEBHOOK_SECRET).update(`id:${paymentId};request-id:${requestId};ts:${ts};`).digest('hex');
  return request(app)
    .post(`/api/v1/webhooks/mercado-pago?data.id=${paymentId}&type=payment`)
    .set('x-signature', `ts=${ts},v1=${v1}`)
    .set('x-request-id', requestId)
    .send({ id: overrides.id ?? `n-${paymentId}`, type: 'payment', action: 'payment.updated', user_id: provider.user, data: { id: paymentId } });
}

const remotePayment = (id: string, intentId: string | null, amountCents: bigint, status: ProviderPayment['status'] = 'APPROVED') =>
  remote.set(id, { id, status, amountCents, refundedCents: 0n, currency: 'ARS', paidAt: new Date(), approvedAt: new Date(), externalReference: intentId });

beforeAll(async () => {
  const tokens = await createTokens();
  [owner, other, admin] = [await createUser(tokens, 'duena'), await createUser(tokens, 'ajeno'), await createUser(tokens, 'admin')];
  services = {
    client, crypto: createCrypto(randomBytes(32).toString('base64')), payments, ai, frontendUrl: 'https://miclub.test', wakeWorker: () => undefined,
  };
  app = createApp({ auth: { runtimeClient: client, keys: tokens.keys }, services });
});

afterAll(async () => {
  await deleteOrganizations(db, [orgA, orgB].filter(Boolean));
  await db.user.deleteMany({ where: { authUserId: { in: [owner, other, admin].map((u) => u.authUserId) } } });
  await Promise.all([db.$disconnect(), client.$disconnect()]);
});

describe('club y permisos', () => {
  it('una persona registrada crea su club y queda como dueña', async () => {
    expect((await ok(apiAs(app, owner).get('/me/organizations'))).organizations).toEqual([]);
    orgA = (await ok(apiAs(app, owner).post('/organizations', { name: 'Club Atlético Á', color: '#123f8c' }), 201)).id;
    orgB = (await ok(apiAs(app, other).post('/organizations', { name: 'Club B' }), 201)).id;
    expect((await ok(apiAs(app, owner).get('/me/organizations'))).organizations).toEqual([{ id: orgA, name: 'Club Atlético Á', role: 'OWNER', color: '#123f8c', secondaryColor: null }]);
    club = apiAs(app, owner, orgA);
  });

  it('sin token no hay acceso y el club ajeno responde 403', async () => {
    expect((await request(app).get('/api/v1/me/organizations')).status).toBe(401);
    expect((await apiAs(app, other, orgA).get('/accounts')).status).toBe(403);
  });

  it('el dueño suma un administrador, que no puede tocar la configuración ni Mercado Pago', async () => {
    await ok(club.post('/members', { email: admin.email }), 404);
    await ok(apiAs(app, admin).get('/me/organizations'));
    await ok(club.post('/members', { email: admin.email }), 201);
    const asAdmin = apiAs(app, admin, orgA);
    // Recién sumado no tiene ningún permiso: el dueño se los asigna.
    await ok(asAdmin.get('/accounts'), 403);
    const member = (await ok(club.get('/members'))).members.find((m: { email: string }) => m.email === admin.email);
    await ok(club.put(`/members/${member.id}/permissions`, { permissions: ['members.view', 'finance.view'] }));
    await ok(asAdmin.get('/accounts'));
    await ok(asAdmin.patch('/organization', { dueDay: 5 }), 403);
    await ok(asAdmin.post('/mercado-pago/connect'), 403);
    await ok(asAdmin.post('/members', { email: other.email }), 403);
    await ok(club.patch('/organization', { dueDay: 15 }));
    await ok(asAdmin.patch('/organization', { color: '#c8102e' }), 403);
    await ok(club.patch('/organization', { color: 'red' }), 400);
    expect(await ok(club.patch('/organization', { color: '#C8102E' }))).toMatchObject({ color: '#c8102e', dueDay: 15 });
    // El segundo color es opcional: se guarda, se valida y se puede quitar.
    await ok(club.patch('/organization', { secondaryColor: 'azul' }), 400);
    expect(await ok(club.patch('/organization', { secondaryColor: '#FFD200' }))).toMatchObject({ color: '#c8102e', secondaryColor: '#ffd200' });
    expect(await ok(club.patch('/organization', { secondaryColor: null }))).toMatchObject({ secondaryColor: null });
    const mine = (await ok(club.get('/me/organizations'))).organizations;
    expect(mine.find((o: { id: string }) => o.id === orgA).color).toBe('#c8102e');
    expect((await db.organization.findUniqueOrThrow({ where: { id: orgB } })).color).toBeNull();
  });

  it('volver a sumar a la dueña no la degrada, y el club no queda sin dueño', async () => {
    await ok(club.post('/members', { email: owner.email, role: 'ADMIN' }), 201);
    const { members } = await ok(club.get('/members'));
    const self = members.find((m: { email: string }) => m.email === owner.email);
    expect(self.role).toBe('OWNER');
    await ok(club.delete(`/members/${self.id}`), 400);
  });
});

describe('importación, padrón y emisión', () => {
  let periodId: string;

  it('importa 500 socios con datos sucios y un reporte de descartes', async () => {
    const lines = ['Apellido y Nombre;DNI;Categoría;Teléfono;Email'];
    for (let i = 0; i < 500; i += 1) {
      const dni = i % 10 === 0 ? 'no tiene' : `30.${String(100 + Math.floor(i / 10))}.${String(100 + (i % 10))}`;
      lines.push(`Apellido${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))} Nombre;${dni};${i % 2 ? 'Activo' : ' ACTIVO'};;repetido@test.local`);
    }
    lines.push('Total;500;;;');
    aiValue = null; // Respuesta inválida: tiene que quedar el plan por reglas.
    const { id } = await ok(
      club.raw('/imports').set('Content-Type', 'text/csv').set('X-File-Name', encodeURIComponent('padrón.csv')).send(lines.join('\n')), 201,
    );
    expect((await ok(club.get(`/imports/${id}`))).status).toBe('ANALYZING');
    await runJobs();
    const batch = await ok(club.get(`/imports/${id}`));
    expect(batch).toMatchObject({ status: 'READY', planSource: 'rules', fileName: 'padrón.csv' });
    expect(batch.notice).toMatch(/reglas/);
    // Las 50 filas sin DNI no entran hasta que se corrijan.
    expect(batch.preview.people).toHaveLength(450);
    expect(batch.preview.pending).toHaveLength(50);
    expect(batch.preview.discarded).toHaveLength(1);
    const { row } = batch.preview.pending[0];
    const repeated = await ok(club.put(`/imports/${id}/rows/${row}/dni`, { dni: '30.100.101', version: batch.preview.version }));
    expect(repeated.preview.pending.map((p: { reason: string }) => p.reason)).toContain('DNI repetido en el archivo en personas distintas');
    const fixed = await ok(club.put(`/imports/${id}/rows/${row}/dni`, { dni: '33.999.888', version: repeated.preview.version }));
    await ok(club.put(`/imports/${id}/rows/${row}/dni`, { dni: '33.999.000', version: repeated.preview.version }), 409);
    await ok(club.put(`/imports/${id}/rows/${row}/dni`, { dni: '33.999.000' }), 400);
    expect(fixed.preview.people).toHaveLength(451);

    const { version } = fixed.preview;
    await ok(club.post(`/imports/${id}/confirm`, { version, expectedPeople: 450 }), 409);
    const report = await ok(club.post(`/imports/${id}/confirm`, { version, expectedPeople: 451 }));
    expect(report).toMatchObject({ people: 451, newCategories: ['Activo'] });
    expect(report.pending).toHaveLength(49);
    expect(report.pendingCount).toBe(49);
    await ok(club.post(`/imports/${id}/confirm`, { version, expectedPeople: 451 }), 409);
    const stored = await db.importBatch.findUniqueOrThrow({ where: { id } });
    expect(stored.rows).toEqual([]);
  });

  it('usa el plan de la IA, sin mandarle documentos, y paga una sola vez por archivo', async () => {
    aiValue = {
      sheet: 0, headerRow: 0, nameOrder: 'LAST_FIRST', discardRows: [],
      categories: [{ from: 'Cad.', to: 'Cadete' }],
      columns: [
        { index: 0, field: 'lastName', confidence: 'high' }, { index: 1, field: 'firstName', confidence: 'high' },
        { index: 2, field: 'dni', confidence: 'medium' }, { index: 3, field: 'category', confidence: 'high' },
        { index: 4, field: 'familyGroup', confidence: 'medium' }, { index: 5, field: 'phone', confidence: 'high' },
      ],
    };
    const calls = aiInputs.length;
    const file = 'Col1;Col2;Nº;Tipo X;Col5;Col6\nPérez;Marta;40111222;Cad.;7;221 555-1234\nGómez;Tomás;40111333;Cadete;7;\nRuiz;Eva;40111444;Cadete;;';
    let batch;
    for (let i = 0; i < 2; i += 1) {
      const { id } = await ok(club.raw('/imports').set('Content-Type', 'text/csv').send(file), 201);
      await runJobs();
      batch = await ok(club.get(`/imports/${id}`));
    }
    expect(aiInputs.length - calls).toBe(1);
    expect(aiInputs.at(-1)).not.toContain('40111222');
    expect(batch).toMatchObject({ planSource: 'ai', status: 'READY' });
    expect(batch.preview.categories).toEqual([{ name: 'Cadete', count: 3 }]);
    expect(batch.preview.groups.map((g: { rows: number[] }) => g.rows.length)).toEqual([2, 1]);
    await ok(club.post(`/imports/${batch.id}/confirm`, { version: batch.preview.version, expectedPeople: 3, joinGroups: [0] }));
  });

  it('no emite si falta un precio, y muestra el resumen antes', async () => {
    periodId = (await ok(club.post('/billing-periods', { year: 2026, month: 8, dueDate: '2026-08-10' }), 201)).id;
    // Los socios importados ingresaron hoy: para agosto quedan afuera, y el resumen lo dice.
    const early = await ok(club.get(`/billing-periods/${periodId}/preview`));
    expect(early.items).toHaveLength(0);
    expect(early.joinedLaterCount).toBeGreaterThan(450);
    await db.person.updateMany({ where: { organizationId: orgA }, data: { joinedOn: new Date('2026-01-01') } });
    const preview = await ok(club.get(`/billing-periods/${periodId}/preview`));
    expect(preview.categoriesWithoutPrice).toEqual(['Activo', 'Cadete']);
    await ok(club.post(`/billing-periods/${periodId}/issue`, { expectedTotalCents: 0 }), 409);

    const { categories } = await ok(club.get('/categories'));
    for (const c of categories) {
      const price = c.name === 'Cadete' ? 800_000 : 1_500_000;
      await ok(club.post(`/categories/${c.id}/prices`, { amountCents: price, validFrom: '2026-01-01' }), 201);
      // Un aumento posterior al vencimiento no cambia agosto.
      await ok(club.post(`/categories/${c.id}/prices`, { amountCents: price * 2, validFrom: '2026-09-01' }), 201);
    }
  });

  it('emite desde el padrón: la familia paga una sola cuota sumada, y reemitir no duplica', async () => {
    const preview = await ok(club.get(`/billing-periods/${periodId}/preview`));
    expect(preview.items).toHaveLength(453);
    expect(preview.totalCents).toBe(451 * 1_500_000 + 3 * 800_000);
    await ok(club.post(`/billing-periods/${periodId}/issue`, { expectedTotalCents: 1 }), 409);
    const [first, second] = await Promise.all([1, 2].map(() => club.post(`/billing-periods/${periodId}/issue`, { expectedTotalCents: preview.totalCents })));
    expect([first!.status, second!.status]).toEqual([200, 200]);
    expect([first!.body.createdCount, second!.body.createdCount].sort()).toEqual([0, 453]);
    expect(await db.charge.count({ where: { organizationId: orgA } })).toBe(453);
  });

  it('busca sin acentos por socio, filtra morosos y exporta', async () => {
    const found = await ok(club.get('/accounts?search=gomez%20tomas'));
    expect(found).toMatchObject({ total: 1, accounts: [{ name: 'Familia Pérez', debtCents: 1_600_000, peopleCount: 2, peopleNames: expect.stringMatching(/, /) }] });
    // Cada socio con su DNI, o null si falta cargarlo.
    expect(found.accounts[0].people).toHaveLength(2);
    for (const p of found.accounts[0].people) expect(p).toEqual({ firstName: expect.any(String), dni: p.dni === null ? null : expect.stringMatching(/^\d+$/) });
    expect((await ok(club.get('/accounts?status=IN_ARREARS&limit=5'))).total).toBe(453);
    const csv = await club.get('/accounts/export.csv?search=perez%20marta');
    expect(csv.text).toContain('Familia Pérez;221 555-1234;;2;16000,00');
    const dashboard = await ok(club.get('/dashboard'));
    expect(dashboard).toMatchObject({ activePeople: 454, accountsInArrears: 453, period: { month: 8, collectedCents: 0 } });
  });

  it('da de baja sin borrar, y deja quién y cuándo', async () => {
    const { categories } = await ok(club.get('/categories'));
    const account = await ok(club.post('/accounts', {
      people: [{ firstName: 'Rita', lastName: 'Sosa', dni: '20.123.456', categoryId: categories[0].id }],
    }), 201);
    await ok(club.post('/accounts', { people: [{ firstName: 'Otra', lastName: 'Sosa', dni: '20123456', categoryId: categories[0].id }] }), 409);
    const { people } = await ok(club.get(`/accounts/${account.id}`));
    await ok(club.patch(`/people/${people[0].id}`, { status: 'INACTIVE' }));
    await ok(club.patch(`/people/${people[0].id}`, { firstName: 'X' }), 409);
    const after = await ok(club.get(`/accounts/${account.id}`));
    expect(after.people[0]).toMatchObject({ status: 'INACTIVE', firstName: 'Rita' });
    const { entries } = await ok(club.get('/audit-logs'));
    expect(entries[0]).toMatchObject({ entity: 'person', action: 'update', by: owner.email, before: { status: 'ACTIVE' }, after: { status: 'INACTIVE' } });

    // De a tramos: ninguna entrada se repite ni se pierde.
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { entries: { id: string }[]; nextCursor: string | null } = await ok(club.get(`/audit-logs?limit=2${cursor ? `&cursor=${cursor}` : ''}`));
      expect(page.entries.length).toBeLessThanOrEqual(2);
      seen.push(...page.entries.map((e) => e.id));
      cursor = page.nextCursor;
    } while (cursor && seen.length < entries.length);
    expect(seen.slice(0, entries.length)).toEqual(entries.map((e: { id: string }) => e.id).slice(0, seen.length));
    await ok(club.get('/audit-logs?cursor=basura'), 400);
  });
});

describe('cuenta corriente', () => {
  let accountId: string;
  const statement = () => ok(club.get(`/accounts/${accountId}/statement`));

  it('cargo suelto, bonificación y anulación sin tocar el cargo original', async () => {
    accountId = (await ok(club.get('/accounts?search=ruiz'))).accounts[0].id;
    const charge = await ok(club.post(`/accounts/${accountId}/charges`, {
      type: 'REGISTRATION', concept: 'Matrícula', amountCents: 50_000, dueDate: '2026-08-20',
    }), 201);
    const url = `/charges/${charge.id}/adjustments`;
    await ok(club.post(url, { type: 'DISCOUNT', amountCents: 60_000, reason: 'Beca' }), 400);
    await ok(club.post(url, { type: 'DISCOUNT', amountCents: 20_000, reason: 'Beca' }), 201);
    let s = await statement();
    expect(s.charges[1]).toMatchObject({ amountCents: 50_000, adjustedCents: 20_000, outstandingCents: 30_000, status: 'PENDING', period: null });
    await ok(club.post(url, { type: 'VOID', reason: 'Error de carga' }), 201);
    await ok(club.post(url, { type: 'VOID', reason: 'De nuevo' }), 409);
    s = await statement();
    expect(s.charges[1]).toMatchObject({ outstandingCents: 0, status: 'VOIDED' });
    expect(s.totals).toMatchObject({ debtCents: 800_000, adjustedCents: 50_000 });
  });

  it('un pago puede elegir qué cargo cancela, y tiene constancia', async () => {
    const extra = await ok(club.post(`/accounts/${accountId}/charges`, {
      type: 'EXTRAORDINARY', concept: 'Rifa', amountCents: 10_000, dueDate: '2026-12-31',
    }), 201);
    const { payment } = await ok(club.post(`/accounts/${accountId}/payments`, { amountCents: 15_000, method: 'CASH', chargeId: extra.id }).set('Idempotency-Key', randomUUID()), 201);
    const receipt = await ok(club.get(`/payments/${payment.id}/receipt`));
    expect(receipt.applied.map((a: { concept: string; amountCents: number }) => [a.concept, a.amountCents]).sort()).toEqual([['Cuota 08/2026', 5_000], ['Rifa', 10_000]]);
    const reversed = await ok(club.post(`/accounts/${accountId}/payments/${payment.id}/reversal`, { reason: 'No existió' }));
    expect(reversed.reason).toBe('No existió');
    expect((await statement()).totals.debtCents).toBe(810_000);
  });

  it('la base rechaza ajustar o cobrar de más aunque el código se equivoque', async () => {
    const [charge] = (await statement()).charges;
    const user = await db.user.findFirstOrThrow({ where: { authUserId: owner.authUserId } });
    await expect(withTenant(orgA, (tx) => tx.chargeAdjustment.create({
      data: { organizationId: orgA, chargeId: charge.id, type: 'DISCOUNT', amountCents: 900_000n, reason: 'x', userId: user.id },
    }), client)).rejects.toThrow(/supera lo que falta/);
    await expect(db.chargeAdjustment.updateMany({ where: { organizationId: orgA }, data: { amountCents: 1n } })).rejects.toThrow(/inmutables/);
  });
});

describe('Mercado Pago', () => {
  let token: string;
  let accountId: string;
  const debt = async () => (await ok(club.get(`/accounts/${accountId}/statement`))).totals;
  const pay = async () => {
    const { url } = await ok(request(app).post(`/api/v1/public/pay/${token}/checkout`).send({}));
    return url.split('/').at(-1) as string;
  };

  it('conecta la cuenta del club con los tokens cifrados', async () => {
    const { url } = await ok(club.post('/mercado-pago/connect'));
    const state = new URL(url).searchParams.get('state')!;
    // El state de un club no sirve para otro.
    await ok(apiAs(app, other, orgB).post('/mercado-pago/callback', { code: 'c', state }), 400);
    await ok(club.post('/mercado-pago/callback', { code: 'c', state }));
    const row = await db.paymentIntegration.findFirstOrThrow({ where: { organizationId: orgA } });
    expect(JSON.stringify(row)).not.toMatch(/ACCESS|REFRESH/);
    // La misma cuenta no puede cobrar para dos clubes.
    const second = await ok(apiAs(app, other, orgB).post('/mercado-pago/connect'));
    await ok(apiAs(app, other, orgB).post('/mercado-pago/callback', { code: 'c', state: new URL(second.url).searchParams.get('state')! }), 409);
    expect((await ok(club.get('/mercado-pago'))).status).toBe('CONNECTED');
  });

  it('el link muestra la deuda sin datos personales y arma el mensaje de WhatsApp', async () => {
    accountId = (await ok(club.get('/accounts?search=marta'))).accounts[0].id;
    const { messages } = await ok(club.post('/collection-messages', { accountIds: [accountId] }));
    expect(messages[0].whatsappUrl).toMatch(/^https:\/\/wa\.me\/5492215551234\?text=/);
    token = messages[0].link.split('/').at(-1);
    const again = await ok(club.post('/collection-messages', { accountIds: [accountId] }));
    expect(again.messages[0].link).toBe(messages[0].link);
    const page = await ok(request(app).get(`/api/v1/public/pay/${token}`));
    expect(page).toMatchObject({ organizationName: 'Club Atlético Á', organizationColor: '#c8102e', debtCents: 1_600_000, canPayOnline: true });
    expect(JSON.stringify(page)).not.toMatch(/40111222|555-1234/);
    await ok(request(app).get(`/api/v1/public/pay/${token.slice(0, -2)}xx`), 404);
  });

  it('el mismo webhook cinco veces produce un solo pago', async () => {
    const intentId = await pay();
    expect(await pay()).toBe(intentId);
    expect(provider.checkouts.filter((id) => id === intentId)).toHaveLength(1);
    remotePayment('1001', intentId, 1_000_000n);
    await ok(notify('1001', { secret: 'otro' }), 401);
    for (let i = 0; i < 5; i += 1) await ok(notify('1001'));
    await ok(notify('1001', { id: 'otra-notificación' }));
    expect(new URL(provider.returnUrl).searchParams.get('volver')).toBe(intentId);
    const status = async (id: string) => (await ok(request(app).get(`/api/v1/public/pay/${token}`).query({ pago: id }))).paymentStatus;
    expect(await status(intentId)).toBe('PENDING');
    await runJobs();
    // Se acreditó aunque quede deuda. Un pago ajeno a esta cuenta no se informa.
    expect(await status(intentId)).toBe('PAID');
    // Con el recibo de ese pago, sin datos personales.
    const { receipt } = await ok(request(app).get(`/api/v1/public/pay/${token}`).query({ pago: intentId }));
    expect(receipt).toMatchObject({ amountCents: 1_000_000, method: 'MERCADO_PAGO', externalReference: 'mp:1001', reversal: null });
    expect(receipt.applied.length).toBeGreaterThan(0);
    const stranger = await db.account.findFirstOrThrow({ where: { organizationId: orgA, id: { not: accountId } } });
    const foreign = await db.paymentIntent.create({
      data: { organizationId: orgA, accountId: stranger.id, chargeIds: [], amountCents: 100n, expiresAt: new Date(Date.now() + 3600_000) },
    });
    expect(await status(foreign.id)).toBeNull();
    expect(await status('1')).toBeNull();
    expect(await db.payment.count({ where: { organizationId: orgA, externalReference: 'mp:1001' } })).toBe(1);
    expect(await debt()).toMatchObject({ debtCents: 600_000, creditCents: 0 });
  });

  it('un pago mayor a la deuda deja saldo a favor, aunque el webhook nunca llegue', async () => {
    const intentId = await pay();
    remotePayment('1002', intentId, 700_000n);
    remotePayment('1003', null, 5n); // Una venta del club ajena a MiClub.
    remotePayment('1004', randomUUID(), 5n); // Referencia desconocida: a revisión.
    await reconcile(services, orgA);
    expect(await debt()).toMatchObject({ debtCents: 0, creditCents: 100_000 });
    const { lastReconciliation } = await ok(club.get('/mercado-pago'));
    expect(lastReconciliation).toMatchObject({ createdCount: 1, checkedCount: 4 });
    expect(lastReconciliation.discrepancies.map((d: { reference: string }) => d.reference)).toEqual(['1004']);
    await reconcile(services, orgA);
    expect(await db.payment.count({ where: { organizationId: orgA, method: 'MERCADO_PAGO' } })).toBe(2);
  });

  it('una devolución informada por Mercado Pago reabre la deuda', async () => {
    const original = remote.get('1001')!;
    remote.set('1001', { ...original, status: 'REVERSED', refundedCents: original.amountCents });
    await ok(notify('1001', { id: 'devolución' }));
    await runJobs();
    expect(await debt()).toMatchObject({ debtCents: 900_000, paidCents: 700_000, creditCents: 0 });
  });

  it('si el club revoca el acceso, lo marca y sigue funcionando a mano', async () => {
    provider.revoked = true;
    await ok(notify('1002', { id: 'revocado' }));
    await runJobs();
    expect((await ok(club.get('/mercado-pago'))).status).toBe('REVOKED');
    expect((await ok(request(app).get(`/api/v1/public/pay/${token}`))).canPayOnline).toBe(false);
    await ok(request(app).post(`/api/v1/public/pay/${token}/checkout`).send({}), 409);
  });
});

describe('conciliación de transferencias', () => {
  it('nace apagada, rechaza sin llamar a la IA y permite prenderla; otro club no cambia', async () => {
    const otherClub = apiAs(app, other, orgB);
    expect((await ok(club.get('/access'))).transfersEnabled).toBe(false);
    // Con un apellido del padrón: sin pistas la IA no se consulta nunca y la prueba no diría nada.
    aiValue = { candidate: 0, confidence: 'high', reason: 'Coincide el apellido.' };
    const calls = aiInputs.length;
    const transferCount = await db.transfer.count({ where: { organizationId: orgA } });
    const denied = await club.post('/transfers', { transfers: [{ description: 'TRANSF DE RUIZ', amountCents: 100, occurredOn: '2026-12-01' }] });
    expect(denied.status).toBe(409);
    expect(denied.body.code).toBe('TRANSFERS_DISABLED');
    await runJobs();
    expect(aiInputs.length).toBe(calls);
    expect(await db.transfer.count({ where: { organizationId: orgA } })).toBe(transferCount);
    await ok(club.put('/collection-rules', { transfersEnabled: true }));
    expect((await ok(club.get('/access'))).transfersEnabled).toBe(true);
    expect((await ok(otherClub.get('/access'))).transfersEnabled).toBe(false);
    await ok(club.post('/transfers', { transfers: [{ description: 'TRANSF DE RUIZ', amountCents: 100, occurredOn: '2026-12-01' }] }), 201);
    await runJobs();
    expect(aiInputs.length).toBe(calls + 1);
    await ok(club.put('/collection-rules', { transfersEnabled: false }));
    const { transfers } = await ok(club.get('/transfers'));
    const pending = transfers.find((t: { description: string }) => t.description === 'TRANSF DE RUIZ');
    expect(pending).toBeDefined();
    await ok(club.post(`/transfers/${pending.id}/discard`));
  });

  it('la carga y el cambio de regla respetan permisos', async () => {
    const asAdmin = apiAs(app, admin, orgA);
    const member = (await ok(club.get('/members'))).members.find((m: { email: string }) => m.email === admin.email);
    const original = [...member.permissions];
    try {
      await ok(club.put(`/members/${member.id}/permissions`, { permissions: ['finance.view', 'transfers.reconcile'] }));
      expect((await ok(asAdmin.get('/access'))).transfersEnabled).toBe(false);
      expect((await asAdmin.put('/collection-rules', { transfersEnabled: true })).status).toBe(403);
    } finally {
      await ok(club.put(`/members/${member.id}/permissions`, { permissions: original }));
    }
  });

  const add = async (description: string, externalReference: string) => {
    await ok(club.put('/collection-rules', { transfersEnabled: true }));
    await ok(club.post('/transfers', { transfers: [{ description, amountCents: 100_000, occurredOn: '2026-12-01', externalReference }] }), 201);
    await runJobs();
    const { transfers } = await ok(club.get('/transfers'));
    return transfers.find((t: { description: string }) => t.description === description);
  };

  it('la IA sugiere, una persona confirma y la próxima vez no hace falta la IA', async () => {
    aiValue = { candidate: 0, confidence: 'high', reason: 'Coincide el apellido.' };
    const transfer = await add('TRANSF DE RUIZ', 'T1');
    expect(transfer.suggestion).toMatchObject({ source: 'ai', confidence: 'high' });
    const { accountId } = transfer.suggestion;
    // Con los nombres de pila, para distinguir dos familias con el mismo apellido.
    expect(transfer.suggestion.candidates[0].members.length).toBeGreaterThan(0);
    // Sugerir no mueve plata.
    expect(await db.payment.count({ where: { organizationId: orgA, method: 'TRANSFER' } })).toBe(0);
    await ok(club.post(`/transfers/${transfer.id}/confirm`, { accountId }));
    await ok(club.post(`/transfers/${transfer.id}/confirm`, { accountId }), 409);
    expect((await ok(club.get(`/accounts/${accountId}/statement`))).totals.debtCents).toBe(710_000);

    const calls = aiInputs.length;
    const next = await add('Transf. de Ruíz', 'T2');
    expect(next.suggestion).toMatchObject({ source: 'alias', accountId });
    expect(aiInputs.length).toBe(calls);
    await ok(club.post(`/transfers/${next.id}/discard`));
  });

  it('con el nombre completo de una sola cuenta, las reglas sugieren y no se llama a la IA', async () => {
    const calls = aiInputs.length;
    const transfer = await add('TRANSFERENCIA EVA RUIZ', 'T0');
    expect(transfer.suggestion).toMatchObject({ source: 'rules', confidence: 'medium' });
    expect(transfer.suggestion.accountId).not.toBeNull();
    expect(aiInputs.length).toBe(calls);
    await ok(club.post(`/transfers/${transfer.id}/discard`));
  });

  it('con baja confianza no sugiere, y repetir la referencia no duplica', async () => {
    aiValue = { candidate: 0, confidence: 'low', reason: 'Dudoso.' };
    const transfer = await add('PAGO TOMAS', 'T3');
    expect(transfer.suggestion).toMatchObject({ source: 'rules', accountId: null });
    const repeated = await ok(club.post('/transfers', { transfers: [{ description: 'x', amountCents: 1, occurredOn: '2026-12-01', externalReference: 'T3' }] }), 201);
    expect(repeated).toEqual({ createdCount: 0, skippedCount: 1 });
    const metrics = await ok(club.get('/ai/metrics'));
    expect(metrics.transfers).toMatchObject({ accepted: 1, corrected: 0 });
    expect(metrics.tokensThisMonth).toBeGreaterThan(0);
  });

  it('sin presupuesto de IA, todo sigue con reglas', async () => {
    process.env.AI_MONTHLY_TOKEN_BUDGET = '0';
    try {
      const calls = aiInputs.length;
      const transfer = await add('DEPOSITO TOMAS GOMEZ', 'T4');
      expect(transfer.suggestion.source).toBe('rules');
      expect(aiInputs.length).toBe(calls);
    } finally {
      delete process.env.AI_MONTHLY_TOKEN_BUDGET;
    }
  });

  it('sin presupuesto de dinero, todo sigue con reglas', async () => {
    process.env.AI_MONTHLY_BUDGET_USD = '0';
    try {
      const calls = aiInputs.length;
      const transfer = await add('PAGO TOMAS DOS', 'T5');
      expect(transfer.suggestion.source).toBe('rules');
      expect(aiInputs.length).toBe(calls);
    } finally {
      delete process.env.AI_MONTHLY_BUDGET_USD;
    }
  });

  it('cada llamada queda registrada con proveedor, modelo, costo entero y sin el texto enviado', async () => {
    const rows = await db.aiCall.findMany({ where: { organizationId: orgA } });
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row).toMatchObject({ provider: 'claude', model: 'falso', attempts: expect.any(Number) });
      expect(Number.isInteger(row.costMicroUsd)).toBe(true);
      expect(row.costMicroUsd).toBeGreaterThan(0);
      expect(JSON.stringify(row)).not.toContain('RUIZ');
    }
    // La respuesta de la conciliación puede nombrar a un socio: no se guarda.
    expect(rows.filter((r) => r.task === 'transfer-ranking' && r.result !== null)).toEqual([]);
    const metrics = await ok(club.get('/ai/metrics'));
    expect(metrics.costMicroUsdThisMonth).toBeGreaterThan(0);
    expect(metrics.tasks[0]).toMatchObject({ provider: 'claude', model: 'falso' });
  });
});

describe('aislamiento de todas las tablas', () => {
  it('cada tabla con organization_id tiene RLS forzado, datos de prueba y cero filas para otro club', async () => {
    const tables = await db.$queryRaw<{ name: string; forced: boolean }[]>`
      SELECT c.relname AS name, (c.relrowsecurity AND c.relforcerowsecurity) AS forced
      FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'organization_id'
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'`;
    expect(tables.length).toBeGreaterThanOrEqual(25);
    // Invitaciones y vínculos de socios (cuenta del socio): un caso por tabla nueva.
    const owner = await db.user.findFirstOrThrow({ where: { memberships: { some: { organizationId: orgA } } } });
    const person = await db.person.findFirstOrThrow({ where: { organizationId: orgA } });
    // Permisos de una persona del equipo: un caso para la tabla nueva.
    const adminMembership = await db.organizationMembership.findFirstOrThrow({ where: { organizationId: orgA, role: 'ADMIN' } });
    await db.membershipPermission.create({ data: { organizationId: orgA, membershipId: adminMembership.id, permission: 'people.invite', grantedByUserId: owner.id } });
    await db.membershipInvitation.create({
      data: { organizationId: orgA, email: 'invitado-staff@example.com', tokenHash: randomBytes(32), expiresAt: new Date(Date.now() + 86400_000), createdByUserId: owner.id },
    });
    const invitation = await db.personInvitation.create({
      data: { organizationId: orgA, personId: person.id, invitedEmail: 'invitado-socio@example.com', tokenHash: randomBytes(32), expiresAt: new Date(Date.now() + 86400_000), createdByUserId: owner.id },
    });
    await db.personUserLink.create({
      data: { organizationId: orgA, personId: person.id, userId: owner.id, relation: 'TITULAR', invitationId: invitation.id },
    });
    // Cobro simulado: un caso para la tabla nueva.
    await db.simulatedPayment.create({ data: { organizationId: orgA, intentId: randomUUID(), status: 'PENDING', amountCents: 100n } });
    await db.paymentRetiredAccount.create({ data: { organizationId: orgA, provider: 'mercado_pago', providerUserId: 'anterior', keepUntil: new Date() } });
    // Disciplinas: un caso por tabla nueva (el socio necesita fecha de nacimiento para inscribirse).
    await db.person.update({ where: { id: person.id }, data: { birthDate: new Date('2012-04-05') } });
    const discipline = await db.discipline.create({ data: { organizationId: orgA, name: 'Aislamiento' } });
    const league = await db.league.create({ data: { organizationId: orgA, disciplineId: discipline.id, name: 'Liga' } });
    await db.squadAssignment.create({ data: { organizationId: orgA, membershipId: adminMembership.id, leagueId: league.id, category: 'Sub 14' } });
    const match = await db.match.create({
      data: { organizationId: orgA, leagueId: league.id, playedOn: new Date('2026-05-02'), opponent: 'Rival', venue: 'HOME', createdByUserId: owner.id },
    });
    await db.bodyMeasurement.create({ data: { organizationId: orgA, personId: person.id, measuredOn: new Date('2026-05-02'), heightMm: 1500, createdByUserId: owner.id } });
    await db.anthropometry.create({ data: { organizationId: orgA, personId: person.id, measuredOn: new Date('2026-05-02'), tricepsFold: 95, requestId: randomUUID(), createdByUserId: owner.id } });
    const reserve = await db.person.findFirstOrThrow({ where: { organizationId: orgA, id: { not: person.id } } });
    await db.matchPlayer.createMany({ data: [person, reserve].map((p, i) => ({ organizationId: orgA, matchId: match.id, personId: p.id, starter: i === 0 })) });
    await db.matchSubstitution.create({ data: { organizationId: orgA, matchId: match.id, position: 0, outPersonId: person.id, inPersonId: reserve.id } });
    const season = await db.season.create({ data: { organizationId: orgA, year: 2026, startsOn: new Date('2026-03-01'), endsOn: new Date('2026-12-31') } });
    const equivalence = await db.categoryEquivalence.create({
      data: { organizationId: orgA, leagueId: league.id, seasonId: season.id, name: 'Sub 14', birthYearFrom: 2012, birthYearTo: 2013 },
    });
    await db.enrollment.create({
      data: { organizationId: orgA, personId: person.id, disciplineId: discipline.id, leagueId: league.id, startedOn: new Date('2026-03-01'), createdByUserId: owner.id },
    });
    await db.discountRule.create({
      data: { organizationId: orgA, kind: 'MULTI_DISCIPLINE', valueType: 'PERCENT', percentBp: 1000, updatedByUserId: owner.id },
    });
    await db.scholarship.create({
      data: { organizationId: orgA, personId: person.id, valueType: 'PERCENT', percentBp: 5000, validFrom: new Date('2026-01-01'), reason: 'Beca de prueba', createdByUserId: owner.id },
    });
    await db.billingSettings.create({ data: { organizationId: orgA, stackDiscounts: false, updatedByUserId: owner.id } });
    await db.transferDetails.create({ data: { organizationId: orgA, alias: 'aislamiento.club', holder: 'Club A', updatedByUserId: owner.id } });
    await db.collectionRules.upsert({ where: { organizationId: orgA }, update: {}, create: { organizationId: orgA, updatedByUserId: owner.id } });
    // Adelantos de cuotas y revisiones de pagos: un caso por tabla nueva.
    const paid = await db.payment.findFirstOrThrow({ where: { organizationId: orgA } });
    const anyCharge = await db.charge.findFirstOrThrow({ where: { organizationId: orgA } });
    // Sin los controles de negocio: acá solo interesa que haya filas para probar el aislamiento.
    const advance = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
      const row = await tx.paymentAdvance.create({
        data: { organizationId: orgA, paymentId: paid.id, accountId: paid.accountId, year: 2027, month: 1, amountCents: 1n },
      });
      await tx.paymentAdvanceSettlement.create({ data: { organizationId: orgA, advanceId: row.id, chargeId: anyCharge.id, appliedCents: 0n } });
      return row;
    });
    await db.paymentAdvanceRelease.create({ data: { organizationId: orgA, advanceId: advance.id, userId: owner.id, reason: 'Aislamiento' } });
    await db.paymentReview.upsert({ where: { paymentId: paid.id }, update: {}, create: { organizationId: orgA, paymentId: paid.id, reason: 'ONLINE_EXCESS', excessCents: 1n } });
    await db.paymentRefund.create({ data: { organizationId: orgA, paymentId: paid.id, amountCents: 1n } });
    await db.paymentRequest.upsert({ where: { paymentId: paid.id }, update: {}, create: { organizationId: orgA, paymentId: paid.id, request: {} } });
    await db.lateFeeDismissal.create({ data: { organizationId: orgA, chargeId: anyCharge.id, userId: owner.id } });
    // Avisos de cobranza y promesas de pago: un caso por tabla nueva.
    await db.collectionNotice.create({ data: { organizationId: orgA, accountId: person.accountId, channel: 'WHATSAPP', createdByUserId: owner.id } });
    await db.paymentPromise.create({
      data: { organizationId: orgA, accountId: person.accountId, promisedOn: new Date('2026-12-31'), amountCents: 1_000n, createdByUserId: owner.id },
    });
    const enrolled = await db.enrollment.findFirstOrThrow({ where: { organizationId: orgA, personId: person.id } });
    await db.enrollmentSeasonException.create({
      data: { organizationId: orgA, enrollmentId: enrolled.id, seasonId: season.id, equivalenceId: equivalence.id, reason: 'Aislamiento', createdByUserId: owner.id },
    });
    expect(equivalence.id).toBeTruthy();
    for (const { name, forced } of tables) {
      expect(forced, name).toBe(true);
      const count = (org: string) => withTenant(org, async (tx) => {
        const [row] = await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${name}" WHERE organization_id = $1::uuid`, orgA);
        return row!.n;
      }, client);
      // Sin filas propias, el cero del otro club no probaría nada.
      expect(await count(orgA), name).toBeGreaterThan(0);
      expect(await count(orgB), name).toBe(0);
    }
  }, 30_000);

  it('por la API, el club B no encuentra nada del club A', async () => {
    const accountA = (await ok(club.get('/accounts?search=ruiz'))).accounts[0].id;
    const b = apiAs(app, other, orgB);
    expect((await ok(b.get('/accounts'))).total).toBe(0);
    await ok(b.get(`/accounts/${accountA}`), 404);
    await ok(b.patch(`/accounts/${accountA}`, { name: 'x' }), 404);
    await ok(b.post(`/accounts/${accountA}/payments`, { amountCents: 1, method: 'CASH' }).set('Idempotency-Key', randomUUID()), 404);
    await ok(b.post(`/accounts/${accountA}/charges`, { type: 'EXTRAORDINARY', concept: 'x', amountCents: 1, dueDate: '2026-12-31' }), 404);
    expect((await ok(b.post('/collection-messages', { accountIds: [accountA] }))).messages).toEqual([]);
  });
});
