import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app';
import { readAuthEnv } from '../../config/auth';
import { adminClient, runtimeClient, TEST_AUTH_SECRET, randomSecret } from '../../testing/helpers';
import { createIdentity, readLimitOverrides, type Identity } from './identity';

/**
 * El tope por cuenta (demora) bajo carga en paralelo y desde muchas IP, y el tope por IP detrás de un NAT
 * (el wifi de la facultad). Contra Postgres real y con dos "réplicas" de la API.
 *
 * Ninguna comprobación depende de la velocidad de la máquina: las ráfagas se acotan con el tiempo medido, la cola
 * llena se deja llena a mano (`hold`) y la espera por una conexión del pool no corta (ver `beforeAll`).
 */
// Cada prueba hace decenas de ingresos, con el costo real de verificar contraseñas: 5 s no alcanzan en una máquina cargada.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const db = adminClient();
const runtime = runtimeClient();
const PASSWORD = randomSecret();
const ORIGIN = 'http://localhost:5173';
const SPACING_MS = 120;
const MAX_WAIT_MS = 360;

const LIMITS = {
  requestsPerIp: { window: 60, max: 100000 },
  signInPerAccountAndIp: { window: 600, max: 50 },
  signInPerIp: { window: 600, max: 5 },
  signInPerAccount: { window: 3600, max: 3, spacingMs: SPACING_MS, maxWaitMs: MAX_WAIT_MS },
  signInPerIpOverflow: { spacingMs: SPACING_MS, maxWaitMs: MAX_WAIT_MS },
  signInMaxPending: 500,
};

/** Réplica con una cola larga: los tests de la dueña llenan la cola a mano y tienen segundos para comprobar. */
const SLOW = { ...LIMITS, signInPerAccount: { ...LIMITS.signInPerAccount, spacingMs: 1000, maxWaitMs: 5000 } };
/**
 * Réplicas para las ráfagas. Con un turno cada 2 s, lo que se admite casi no depende de cuánto tarde la ráfaga:
 * aun si tardara 60 s entrarían unas 34 de 1.000 (con un turno cada 120 ms serían 500).
 */
const BURST_SPACING_MS = 2000;
const BURST_MAX_WAIT_MS = 6000;
const BURST_TURNS = { spacingMs: BURST_SPACING_MS, maxWaitMs: BURST_MAX_WAIT_MS };
const BURST = { ...LIMITS, signInPerAccount: { ...LIMITS.signInPerAccount, ...BURST_TURNS }, signInPerIpOverflow: BURST_TURNS };
/** Máximo de intentos que la cola puede admitir en `elapsed` ms: uno por turno, más los que ya entran en la cola. */
const admissible = (elapsed: number) => Math.floor(elapsed / BURST_SPACING_MS) + BURST_MAX_WAIT_MS / BURST_SPACING_MS + 1;
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const identities: Identity[] = [];
const apps: Express[] = [];
const emails: string[] = [];
// Los contadores viven 10 minutos en la base: cada corrida usa un rango de IP propio, al azar, para no heredar los de la anterior.
const runBase = 1 + Math.floor(Math.random() * 200);
const runSub = Math.floor(Math.random() * 250);
let nextIp = 0;
/** Cada llamada es una IP distinta (el servidor confía en un proxy: `TRUST_PROXY=1`). */
const freshIp = () => `10.${runBase}.${runSub + Math.floor(nextIp / 250)}.${(nextIp++ % 250) + 1}`;

function replica(limits = LIMITS) {
  const identity = createIdentity({ env: readAuthEnv()!, limits });
  identities.push(identity);
  const app = createApp({
    identityHandler: identity.handler,
    auth: { runtimeClient: runtime, keys: identity.keys, sessionAlive: (sid) => identity.sessionAlive(sid), identity, frontendUrl: ORIGIN },
  });
  apps.push(app);
  return app;
}
const slowApp = () => replica(SLOW);
const newUser = async (name: string) => {
  const email = `${name}-${randomUUID().slice(0, 8)}@test.local`;
  emails.push(email);
  await identities[0]!.createUser({ email, password: PASSWORD, name });
  return email;
};
const wrong = () => randomSecret();
const signIn = (app: Express, email: string, ip: string, password = PASSWORD, cookie?: string) => {
  const req = request(app).post('/api/auth/sign-in/email').set('Origin', ORIGIN).set('X-Forwarded-For', ip);
  if (cookie) req.set('Cookie', cookie);
  return req.send({ email, password });
};
const deviceCookie = (res: request.Response) =>
  ((res.headers['set-cookie'] as unknown as string[] | undefined) ?? []).map((c) => c.split(';')[0]).find((c) => c?.startsWith('miclub_device='));
const statuses = (responses: request.Response[]) => responses.map((r) => r.status);

beforeAll(async () => {
  process.env.TRUST_PROXY = '1';
  process.env.AUTH_BASE_URL = 'http://127.0.0.1:3100';
  process.env.AUTH_DATABASE_URL ??= 'postgresql://miclub_auth@localhost:55460/miclub_test';
  process.env.BETTER_AUTH_SECRET = TEST_AUTH_SECRET;
  // Cada réplica tiene 4 conexiones y una ráfaga de 1.000 pedidos hace cola por ellas. Con los 5 s por defecto, en una
  // máquina lenta algunos vencían («timeout exceeded when trying to connect») y respondían 500. Acá se prueba el tope de
  // intentos; el vencimiento del pool tiene su prueba en `infrastructure/database/pool.integration.test.ts`.
  process.env.DB_CONNECTION_TIMEOUT_MS = '120000';
  replica();
  replica();
});

afterAll(async () => {
  for (const table of ['session', 'account']) {
    await db.$executeRawUnsafe(`DELETE FROM auth."${table}" WHERE "userId" IN (SELECT id FROM auth."user" WHERE email = ANY($1))`, emails);
  }
  await db.$executeRawUnsafe('DELETE FROM auth."user" WHERE email = ANY($1)', emails);
  for (const identity of identities) await identity.close();
  await db.$disconnect();
  await runtime.$disconnect();
});

/** Fija hasta cuándo está ocupada la cola de una cuenta: el próximo turno libre es dentro de `ms`. */
const hold = (email: string, ms: number) =>
  identities[0]!.pool.query("UPDATE auth.account_turn SET next_at = clock_timestamp() + make_interval(secs => $2) WHERE key = $1", [
    `acct:${sha(email.trim().toLowerCase())}`,
    ms / 1000,
  ]);
/** El próximo turno de una cola (`acct:…` o `ip:…`). Sirve para saber si un ingreso pasó o no por ella. */
const nextTurn = async (key: string): Promise<string | null> => {
  const { rows } = await identities[0]!.pool.query('SELECT next_at::text AS at FROM auth.account_turn WHERE key = $1', [key]);
  return rows[0]?.at ?? null;
};
/** Más que cualquier prueba: la cola no se libera sola mientras dure. */
const ATTACK_MS = 3_600_000;

/** Deja la cola de la cuenta llena y su contador por encima del tope, como si la estuvieran atacando desde muchas IP. */
async function saturate(email: string) {
  const account = sha(email.trim().toLowerCase());
  await identities[0]!.pool.query(
    "INSERT INTO auth.attempt_counter (key, window_start, count) VALUES ($1, now(), 50) ON CONFLICT (key) DO UPDATE SET count = 50, window_start = now()",
    [`fail:acct:${account}`],
  );
  for (let i = 0; i < 20; i++) {
    const { rows } = await identities[0]!.pool.query('SELECT auth.take_turn($1, 1000, 5000) AS ms', [`acct:${account}`]);
    if (rows[0].ms === -1) {
      await hold(email, ATTACK_MS);
      return;
    }
  }
  throw new Error('la cola no se llenó');
}

/** Lleva el contador por cuenta (3 por hora) por encima del tope, con intentos de IP distintas. */
async function overloadAccount(app: Express, email: string) {
  for (let i = 0; i < 4; i++) await signIn(app, email, freshIp(), wrong());
}

describe('tope por cuenta con la cola llena', () => {
  it('1.000 pedidos en paralelo desde IP distintas respetan el ritmo por cuenta: solo caben los de la cola y el resto recibe 429', async () => {
    const [a, b] = [replica(BURST), replica(BURST)];
    const email = await newUser('cola');
    await overloadAccount(a, email);

    const started = Date.now();
    const responses = await Promise.all(
      Array.from({ length: 1000 }, (_, i) => signIn(i % 2 ? a : b, email, freshIp(), wrong())),
    );
    const elapsed = Date.now() - started;
    const counts = statuses(responses).reduce<Record<number, number>>((acc, s) => ({ ...acc, [s]: (acc[s] ?? 0) + 1 }), {});

    // En total, nunca más de un intento por turno desde que empezó (más los de la cola), por muchos que lleguen y desde
    // donde lleguen. La cola está en la base: vale para las dos réplicas juntas.
    expect(counts[401] ?? 0).toBeGreaterThanOrEqual(1);
    expect(counts[401] ?? 0).toBeLessThanOrEqual(admissible(elapsed));
    expect((counts[401] ?? 0) + (counts[429] ?? 0)).toBe(1000);
    // Con la cola llena el resto se rechaza: la gran mayoría recibe 429.
    expect(counts[429] ?? 0).toBeGreaterThan(850);
  }, 180_000);

  it('no revela si la cuenta existe: una cuenta inventada se comporta igual', async () => {
    const [a] = apps as [Express];
    const ghost = `fantasma-${randomUUID().slice(0, 8)}@test.local`;
    await saturate(ghost);
    const responses = await Promise.all(Array.from({ length: 30 }, () => signIn(a, ghost, freshIp(), wrong())));
    const counts = statuses(responses);
    expect(counts.filter((s) => s === 401).length).toBe(0);
    expect(counts.filter((s) => s === 429).length).toBe(30);
    expect(responses.find((r) => r.status === 429)!.body.message).toMatch(/Demasiados intentos/);
  });

  it('la dueña que ya ingresó desde su IP o su dispositivo entra sin esperar, aunque la cola esté llena; un dispositivo nuevo recibe 429 hasta que baje', async () => {
    const [a, b] = [slowApp(), slowApp()];
    const email = await newUser('duena');
    const home = freshIp();
    const first = await signIn(a, email, home);
    expect(first.status).toBe(200);
    const device = deviceCookie(first);
    expect(device, 'el ingreso correcto deja un dispositivo de confianza').toBeDefined();

    // Alguien ataca la cuenta desde muchas IP y llena la cola.
    await saturate(email);

    const queue = `acct:${sha(email)}`;
    const busyUntil = await nextTurn(queue);
    const fromHome = await signIn(a, email, home);
    expect(fromHome.status, 'misma IP').toBe(200);

    const otherPlace = await signIn(b, email, freshIp(), PASSWORD, device);
    expect(otherPlace.status, 'mismo dispositivo desde otra IP').toBe(200);
    expect(await nextTurn(queue), 'la dueña no pasa por la cola: no reserva turno').toBe(busyUntil);

    const stranger = await signIn(b, email, freshIp());
    expect(stranger.status, 'IP y dispositivo desconocidos con la cola llena').toBe(429);

    // Pasado el ataque, la cola se libera sola (le quedan los 5 s que deja la última tanda) y la dueña entra desde cualquier lado.
    await hold(email, 5000);
    await new Promise((resolve) => setTimeout(resolve, 5100));
    const last = await signIn(a, email, freshIp());
    expect(last.status, JSON.stringify(last.body)).toBe(200);
  });

  it('un dispositivo ajeno no sirve para otra cuenta', async () => {
    const a = slowApp();
    const mine = await newUser('mia');
    const other = await newUser('otra');
    const login = await signIn(a, mine, freshIp());
    const device = deviceCookie(login)!;
    await saturate(other);
    const res = await signIn(a, other, freshIp(), PASSWORD, device);
    expect(res.status).toBe(429);
  });
});

describe('dispositivo de confianza', () => {
  it('una cookie que eligió otra persona no sirve: solo vale un identificador que emitió el servidor (firmado)', async () => {
    const a = slowApp();
    const victim = await newUser('plantada');
    // Quien puede escribir cookies del sitio (otro subdominio) planta un valor que él conoce; la víctima ingresa con él.
    const planted = `miclub_device=${randomBytes(32).toString('base64url')}`;
    const login = await signIn(a, victim, freshIp(), PASSWORD, planted);
    expect(login.status).toBe(200);
    expect(deviceCookie(login)).not.toBe(planted);
    // Con ese valor, el atacante no entra a la cuenta de la víctima cuando la cola está llena.
    await saturate(victim);
    expect((await signIn(a, victim, freshIp(), wrong(), planted)).status).toBe(429);
    // Con la cookie que sí emitió el servidor, la dueña entra.
    expect((await signIn(a, victim, freshIp(), PASSWORD, deviceCookie(login))).status).toBe(200);
  });

  it('quien ingresa mil veces desde dispositivos nuevos no hace crecer la tabla: se guardan los últimos de cada cuenta', async () => {
    const a = slowApp();
    const email = await newUser('muchos');
    for (let i = 0; i < 24; i++) expect((await signIn(a, email, freshIp())).status).toBe(200);
    const { rows } = await identities[0]!.pool.query(
      "SELECT kind, count(*)::int AS n FROM auth.trusted_login WHERE account_key = $1 GROUP BY kind", [sha(email)],
    );
    for (const row of rows) expect(row.n, row.kind).toBeLessThanOrEqual(20);
  });
});

describe('tope por IP detrás de un NAT', () => {
  it('las equivocaciones de quien ya ingresó desde esa IP no gastan el tope por IP', async () => {
    const [a] = apps as [Express];
    const nat = freshIp();
    const regulars = await Promise.all(Array.from({ length: 8 }, (_, i) => newUser(`habitual${i}`)));
    for (const email of regulars) expect((await signIn(a, email, nat)).status).toBe(200);
    // 8 equivocaciones de gente conocida desde el mismo wifi (el tope es 5): ninguna bloquea.
    for (const email of regulars) expect((await signIn(a, email, nat, wrong())).status).toBe(401);
    // Y un desconocido todavía tiene sus 5 fallas.
    const strangers = await Promise.all(Array.from({ length: 6 }, (_, i) => newUser(`nuevo${i}`)));
    const results: number[] = [];
    for (const email of strangers) results.push((await signIn(a, email, nat, wrong())).status);
    expect(results.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    // Pasado el tope, una cuenta sin fallas propias sigue por la cola (401 con demora); la que ya falló, 429.
    expect(results[5]).toBe(401);
    expect((await signIn(a, strangers[0]!, nat, wrong())).status).toBe(429);
  });

  it('con el tope superado entra, con demora, quien tiene la contraseña correcta en una cuenta sin fallas propias; una cuenta con fallas propias recibe 429', async () => {
    const [a] = apps as [Express];
    const nat = freshIp();
    // Seis cuentas distintas fallan una vez cada una: el tope por IP (5) queda superado.
    for (let i = 0; i < 6; i++) await signIn(a, await newUser(`rociado${i}`), nat, wrong());

    const fresh = await newUser('recien-llegada');
    const queue = `ip:${sha(nat)}`;
    const before = await nextTurn(queue);
    const ok = await signIn(a, fresh, nat);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    // «Con demora» = pasó por la cola de la IP y reservó su turno. Cuánto espera depende de cuándo llega.
    expect(await nextTurn(queue), 'reservó un turno en la cola de la IP').not.toBe(before);

    const sprayed = await newUser('con-fallas');
    await signIn(a, sprayed, freshIp(), wrong());
    const blocked = await signIn(a, sprayed, nat);
    expect(blocked.status, 'la cuenta ya tenía una falla propia').toBe(429);
  });

  it('con el tope superado, probar muchas cuentas sin fallas desde la misma IP sigue acotado a la cola', async () => {
    const [a, b] = [replica(BURST), replica(BURST)];
    const nat = freshIp();
    for (let i = 0; i < 6; i++) await signIn(a, await newUser(`base${i}`), nat, wrong());
    const targets = await Promise.all(Array.from({ length: 60 }, (_, i) => newUser(`objetivo${i}`)));
    const started = Date.now();
    const responses = await Promise.all(targets.map((email, i) => signIn(i % 2 ? a : b, email, nat, wrong())));
    const elapsed = Date.now() - started;
    const counts = statuses(responses);
    // Un intento por turno desde que empezó, más los de la cola; el resto, 429.
    expect(counts.filter((s) => s === 401).length).toBeLessThanOrEqual(admissible(elapsed));
    expect(counts.filter((s) => s === 429).length).toBeGreaterThanOrEqual(30);
  }, 120_000);
});

describe('mantenimiento y configuración', () => {
  it('la limpieza borra los turnos y los ingresos de confianza vencidos, y deja los vigentes', async () => {
    const pool = identities[0]!.pool;
    const tag = randomUUID();
    await pool.query("INSERT INTO auth.account_turn (key, next_at) VALUES ($1, now() - interval '3 hours'), ($2, now() + interval '5 seconds')", [`t:old:${tag}`, `t:new:${tag}`]);
    await pool.query("INSERT INTO auth.trusted_login (account_key, kind, key_hash, last_ok) VALUES ($1, 'ip', 'a', now() - interval '200 days'), ($1, 'ip', 'b', now())", [`t:${tag}`]);
    await identities[0]!.purgeAttempts();
    const turns = await pool.query('SELECT key FROM auth.account_turn WHERE key LIKE $1', [`t:%:${tag}`]);
    expect(turns.rows.map((r) => r.key)).toEqual([`t:new:${tag}`]);
    const trusted = await pool.query('SELECT key_hash FROM auth.trusted_login WHERE account_key = $1', [`t:${tag}`]);
    expect(trusted.rows.map((r) => r.key_hash)).toEqual(['b']);
    await pool.query('DELETE FROM auth.account_turn WHERE key LIKE $1', [`t:%:${tag}`]);
    await pool.query('DELETE FROM auth.trusted_login WHERE account_key = $1', [`t:${tag}`]);
  });

  it('AUTH_SIGNIN_PER_IP_MAX sube o baja el tope por IP, y un valor inválido lo deja como está', () => {
    expect(readLimitOverrides({ AUTH_SIGNIN_PER_IP_MAX: '250' }).signInPerIp).toEqual({ window: 600, max: 250 });
    for (const bad of [undefined, '', '0', '-3', 'x', '1.5']) expect(readLimitOverrides({ AUTH_SIGNIN_PER_IP_MAX: bad })).toEqual({});
  });
});
