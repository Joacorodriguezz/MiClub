import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app';
import { readAuthEnv } from '../../config/auth';
import { adminClient, randomSecret, runtimeClient, TEST_AUTH_SECRET } from '../../testing/helpers';
import { createIdentity, DEFAULT_LIMITS, type Identity, type IdentityLimits } from './identity';

/**
 * El tope general de `/api/auth/*` con sus valores de producción: ventana real por minuto, sesiones válidas contadas por
 * sesión y todo lo demás por IP. Contra Postgres real y con dos "réplicas" de la API.
 */
const db = adminClient();
const runtime = runtimeClient();
const PASSWORD = randomSecret();
const ORIGIN = 'http://localhost:5173';

// Solo se aflojan los topes del ingreso: los que se prueban acá son los de verdad.
const LIMITS: Partial<IdentityLimits> = {
  signInPerAccountAndIp: { window: 60, max: 100000 },
  signInPerIp: { window: 60, max: 100000 },
  signInPerAccount: { window: 60, max: 100000, spacingMs: 1, maxWaitMs: 1 },
};

const identities: Identity[] = [];
const apps: Express[] = [];
const emails: string[] = [];
const runBase = 1 + Math.floor(Math.random() * 200);
const runSub = Math.floor(Math.random() * 250);
let nextIp = 0;
const freshIp = () => `10.${runBase}.${(runSub + Math.floor(nextIp / 250)) % 250}.${(nextIp++ % 250) + 1}`;

beforeAll(() => {
  process.env.TRUST_PROXY = '1';
  process.env.AUTH_BASE_URL = 'http://127.0.0.1:3100';
  process.env.AUTH_DATABASE_URL ??= 'postgresql://miclub_auth@localhost:55460/miclub_test';
  process.env.BETTER_AUTH_SECRET = TEST_AUTH_SECRET;
  for (let i = 0; i < 2; i++) {
    const identity = createIdentity({ env: readAuthEnv()!, limits: LIMITS });
    identities.push(identity);
    apps.push(createApp({
      identityHandler: identity.handler,
      auth: { runtimeClient: runtime, keys: identity.keys, sessionAlive: (sid) => identity.sessionAlive(sid), identity, frontendUrl: ORIGIN },
    }));
  }
});

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

afterAll(async () => {
  for (const table of ['session', 'account']) {
    await db.$executeRawUnsafe(`DELETE FROM auth.${table} WHERE "userId" IN (SELECT id FROM auth."user" WHERE email = ANY($1))`, emails);
  }
  await db.$executeRaw`DELETE FROM auth."user" WHERE email = ANY(${emails})`;
  await Promise.all(identities.map((i) => i.close()));
  await db.$disconnect();
  await runtime.$disconnect();
});

/** Pasa el tiempo: el reloj del proceso y, como las ventanas viven en la base, las ventanas guardadas. */
async function advance(seconds: number): Promise<void> {
  vi.setSystemTime(Date.now() + seconds * 1000);
  await db.$executeRaw`UPDATE auth.attempt_counter SET window_start = window_start - make_interval(secs => ${seconds}) WHERE key LIKE 'rl:%'`;
}

/** Una persona con su sesión abierta desde `ip`. */
async function person(ip: string) {
  const email = `limite-${randomUUID().slice(0, 8)}@test.local`;
  emails.push(email);
  await identities[0]!.createUser({ email, password: PASSWORD, name: 'Persona' });
  const res = await request(apps[0]!).post('/api/auth/sign-in/email').set('Origin', ORIGIN).set('X-Forwarded-For', ip)
    .send({ email, password: PASSWORD });
  expect(res.status).toBe(200);
  const cookie = (res.headers['set-cookie'] as unknown as string[]).map((c) => c.split(';')[0]!).find((c) => c.startsWith('better-auth.session_token='))!;
  const get = (path: string, replica = 0) =>
    request(apps[replica]!).get(`/api/auth${path}`).set('Origin', ORIGIN).set('X-Forwarded-For', ip).set('Cookie', cookie);
  return { email, cookie, get };
}
const read = (path: string, ip: string, cookie?: string, replica = 0) => {
  const req = request(apps[replica]!).get(`/api/auth${path}`).set('Origin', ORIGIN).set('X-Forwarded-For', ip);
  if (cookie) req.set('Cookie', cookie);
  return req;
};
// Cada pedido usa su propio mail: el tope por cuenta + IP es otro y no es el que se prueba acá.
const post = (path: string, ip: string, body: object = {}) =>
  request(apps[0]!).post(`/api/auth${path}`).set('Origin', ORIGIN).set('X-Forwarded-For', ip)
    .send('email' in body ? { ...body, email: `nadie-${randomUUID()}@test.local` } : body);
const tally = (statuses: number[]) => statuses.reduce<Record<number, number>>((c, s) => ({ ...c, [s]: (c[s] ?? 0) + 1 }), {});

/** `count` pedidos, de a 20 a la vez: en paralelo sin agotar el pool en una máquina lenta. */
async function burst(count: number, send: (i: number) => PromiseLike<request.Response>): Promise<request.Response[]> {
  const responses: request.Response[] = [];
  for (let from = 0; from < count; from += 20) {
    responses.push(...await Promise.all(Array.from({ length: Math.min(20, count - from) }, (_, i) => send(from + i))));
  }
  return responses;
}

describe('leer y renovar una sesión válida', () => {
  it('5 personas en la misma conexión, con uso continuo durante 6 minutos, nunca reciben 429', async () => {
    const ip = freshIp();
    const people: Awaited<ReturnType<typeof person>>[] = [];
    for (let i = 0; i < 5; i++) people.push(await person(ip));
    const statuses: number[] = [];
    for (let tick = 0; tick < 36; tick++) {
      for (const p of people) statuses.push((await p.get('/get-session')).status, (await p.get('/token')).status);
      await advance(10);
    }
    expect(tally(statuses)).toEqual({ 200: 360 });
  }, 60_000);

  it('30 personas en la misma red hacen 300 lecturas y 300 renovaciones en un minuto sin cortes', async () => {
    const ip = freshIp();
    const people: Awaited<ReturnType<typeof person>>[] = [];
    for (let i = 0; i < 30; i++) people.push(await person(ip));
    const statuses: number[] = [];
    for (let round = 0; round < 10; round++) {
      const responses = await burst(60, (i) => people[i >> 1]!.get(i % 2 ? '/token' : '/get-session', round % 2));
      statuses.push(...responses.map((r) => r.status));
    }
    expect(tally(statuses)).toEqual({ 200: 600 });
  }, 60_000);

  it('una sola sesión tiene su tope: 429 con Retry-After y un mensaje que no la cierra; las demás siguen y al minuto se recupera', async () => {
    const ip = freshIp();
    const [busy, other] = [await person(ip), await person(ip)];
    const { max } = DEFAULT_LIMITS.requestsPerSession;
    const responses = await burst(max + 5, (i) => busy.get('/token', i % 2));
    expect(tally(responses.map((r) => r.status))).toEqual({ 200: max, 429: 5 });
    const blocked = responses.find((r) => r.status === 429)!;
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(blocked.headers['retry-after'])).toBeLessThanOrEqual(60);
    expect(blocked.body.message).toMatch(/Tu sesión sigue abierta/);
    expect(blocked.headers['set-cookie']).toBeUndefined();
    expect((await other.get('/token')).status).toBe(200);
    await advance(61);
    expect((await busy.get('/token')).status).toBe(200);
  }, 60_000);

  it('un token inventado no evita el tope por IP, ni con la sesión cerrada de otro', async () => {
    const ip = freshIp();
    const { max } = DEFAULT_LIMITS.requestsPerIp;
    const responses = await burst(max + 10, () =>
      read('/token', ip, `better-auth.session_token=${randomUUID().replaceAll('-', '')}.firma`));
    expect(tally(responses.map((r) => r.status))).toEqual({ 401: max, 429: 10 });

    const gone = await person(freshIp());
    expect((await post('/sign-out', freshIp()).set('Cookie', gone.cookie)).status).toBe(200);
    expect((await read('/token', ip, gone.cookie)).status).toBe(429);
  }, 60_000);
});

describe('el resto de los topes por IP, con ventana fija por minuto', () => {
  it('un pedido cada 2 segundos sin sesión no se acumula de un minuto al otro', async () => {
    const ip = freshIp();
    const statuses: number[] = [];
    for (let i = 0; i < 150; i++) {
      statuses.push((await read('/jwks', ip)).status);
      await advance(2);
    }
    expect(tally(statuses)).toEqual({ 200: 150 });
  }, 60_000);

  it('las rutas desconocidas comparten un solo contador por IP: inventar rutas no agrega filas ni cupo', async () => {
    const ip = freshIp();
    const { max } = DEFAULT_LIMITS.requestsPerIp;
    const rows = async () => (await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM auth.attempt_counter WHERE key LIKE ${`rl:ip:${createHash('sha256').update(ip).digest('hex')}%`}`)[0]!.n;
    const responses = await burst(max + 5, (i) => read(`/inventada-${i}`, ip));
    expect(tally(responses.map((r) => r.status))).toEqual({ 404: max, 429: 5 });
    expect(await rows()).toBe(1);
    // Una operación conocida tiene su propio contador.
    expect((await read('/jwks', ip)).status).toBe(200);
    expect(await rows()).toBe(2);
  }, 60_000);

  it('el tope general es exacto con las dos réplicas a la vez', async () => {
    const ip = freshIp();
    const { max } = DEFAULT_LIMITS.requestsPerIp;
    const responses = await burst(max + 30, (i) => read('/jwks', ip, undefined, i % 2));
    expect(tally(responses.map((r) => r.status))).toEqual({ 200: max, 429: 30 });
  }, 60_000);

  it.each([
    ['/request-password-reset', 5, { email: 'nadie@test.local' }],
    ['/reset-password', 10, { token: 'inventado', newPassword: 'x' }],
    ['/two-factor/verify-totp', 30, { code: '000000' }],
    ['/change-password', 3, { currentPassword: 'x', newPassword: 'x' }],
    ['/sign-in/email', 120, {}],
  ] as const)('%s admite %i por ventana y después 429 con Retry-After', async (path, max, body) => {
    const ip = freshIp();
    const statuses: number[] = [];
    for (let i = 0; i < max; i++) statuses.push((await post(path, ip, body)).status);
    expect(statuses).not.toContain(429);
    const blocked = await post(path, ip, body);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(blocked.body.message).toMatch(/Demasiados pedidos/);
    await advance(61);
    expect((await post(path, ip, body)).status).not.toBe(429);
  }, 60_000);
});

describe('con el tope por IP lleno, quien ya es conocido igual ingresa', () => {
  const signIn = (ip: string, email: string, password = PASSWORD, cookie?: string) => {
    const req = request(apps[0]!).post('/api/auth/sign-in/email').set('Origin', ORIGIN).set('X-Forwarded-For', ip);
    if (cookie) req.set('Cookie', cookie);
    return req.send({ email, password });
  };
  const flood = (ip: string) => burst(150, () => signIn(ip, `nadie-${randomUUID()}@test.local`, 'mala'));
  const account = async () => {
    const email = `limite-${randomUUID().slice(0, 8)}@test.local`;
    emails.push(email);
    await identities[0]!.createUser({ email, password: PASSWORD, name: 'Persona' });
    return email;
  };
  const counters = async () => (await db.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM auth.attempt_counter WHERE key LIKE 'rl:known%'`)[0]!.n;
  const answer = (r: request.Response) => ({ status: r.status, body: r.body as unknown, cookie: r.headers['set-cookie'] });

  it('tras 150 intentos a direcciones inventadas entran la cuenta que ya usó esa IP y la de un dispositivo conocido', async () => {
    const ip = freshIp();
    const [here, elsewhere, stranger] = [await account(), await account(), await account()];
    expect((await signIn(ip, here)).status).toBe(200);
    const away = await signIn(freshIp(), elsewhere);
    const device = (away.headers['set-cookie'] as unknown as string[]).map((c) => c.split(';')[0]!).find((c) => c.startsWith('miclub_device='))!;
    const before = await counters();
    const flooded = tally((await flood(ip)).map((r) => r.status));
    expect(flooded[429]).toBeGreaterThanOrEqual(30);
    expect(await counters()).toBe(before);

    expect((await signIn(ip, here)).status).toBe(200);
    expect((await signIn(ip, elsewhere, PASSWORD, device)).status).toBe(200);
    // Clave mala de una cuenta conocida, cuenta real desconocida acá, inventada y cookie inventada: la misma respuesta.
    const forged = `miclub_device=${'a'.repeat(43)}.${createHmac('sha256', 'otro').update('x').digest('base64url')}`;
    const rejected: request.Response[] = [];
    const took: number[] = [];
    for (const [email, password, cookie] of [
      [here, 'mala'], [stranger, PASSWORD], [`nadie-${randomUUID()}@test.local`, PASSWORD],
      [stranger, PASSWORD, forged], [stranger, PASSWORD, device],
    ] as [string, string, string?][]) {
      const started = performance.now();
      rejected.push(await signIn(ip, email, password, cookie));
      took.push(performance.now() - started);
    }
    // Ningún rechazo vuelve antes del piso, sea la cuenta conocida o no.
    expect(Math.min(...took)).toBeGreaterThanOrEqual(DEFAULT_LIMITS.signInOverCap.minResponseMs - 50);
    for (const r of rejected) expect(answer(r)).toEqual(answer(rejected[2]!));
    expect(rejected[0]!.status).toBe(429);
    // Solo las dos conocidas tienen contador.
    expect(await counters()).toBe(before + 2);

    // El cupo propio también es acotado.
    const { max } = DEFAULT_LIMITS.signInOverCap;
    const own: number[] = [];
    for (let i = 0; i < max; i++) own.push((await signIn(ip, here)).status);
    expect(tally(own)).toEqual({ 200: max - 2, 429: 2 });
  }, 60_000);

  it('las claves malas por la exención no dejan huella: después, la cuenta conocida y la inventada responden igual', async () => {
    const ip = freshIp();
    const known = await account();
    const invented = `nadie-${randomUUID()}@test.local`;
    expect((await signIn(ip, known)).status).toBe(200);
    await flood(ip);
    const rows = async () => (await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM auth.attempt_counter WHERE key LIKE 'fail:%'`)[0]!.n;
    const before = await rows();
    for (let i = 0; i < 10; i++) expect((await signIn(ip, invented, 'mala')).status).toBe(429);
    expect(await rows()).toBe(before);
    for (let i = 0; i < 10; i++) expect((await signIn(ip, known, 'mala')).status).toBe(429);
    // Un solo contador nuevo: el de la exención, y solo para la cuenta conocida.
    expect(await rows()).toBe(before + 1);

    await advance(61);
    const [a, b] = [await signIn(ip, known, 'mala'), await signIn(ip, invented, 'mala')];
    expect(a.status).toBe(401);
    expect(answer(a)).toEqual(answer(b));
    expect((await signIn(ip, known)).status).toBe(200);
  }, 60_000);

  it('sin lugar para retener rechazos, se rechaza antes de verificar también a quien es conocido', async () => {
    const full = createIdentity({
      env: readAuthEnv()!,
      limits: { ...LIMITS, requestsPerIp: { window: 60, max: 1 }, signInMaxPending: 0 },
    });
    identities.push(full);
    const on = createApp({
      identityHandler: full.handler,
      auth: { runtimeClient: runtime, keys: full.keys, sessionAlive: (sid) => full.sessionAlive(sid), identity: full, frontendUrl: ORIGIN },
    });
    const ip = freshIp();
    const known = await account();
    const send = () => request(on).post('/api/auth/sign-in/email').set('Origin', ORIGIN).set('X-Forwarded-For', ip)
      .send({ email: known, password: PASSWORD });
    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(429);
  }, 60_000);
});
