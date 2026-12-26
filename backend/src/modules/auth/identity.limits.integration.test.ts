import { randomBytes, randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { readAuthEnv } from '../../config/auth';
import { adminClient, runtimeClient, TEST_AUTH_SECRET } from '../../testing/helpers';
import { createIdentity, type Identity } from './identity';

/**
 * Límite de intentos de ingreso y de recuperación: nadie puede dejar afuera a otra persona.
 * Cuenta solo fallas, el tope estricto es por cuenta + IP y el tope por cuenta (alto) demora
 * en vez de bloquear. Contra Postgres real.
 */
const db = adminClient();
const runtime = runtimeClient();
const PASSWORD = `t-${randomBytes(12).toString('hex')}`;
const ORIGIN = 'http://localhost:5173';
const SPACING_MS = 80;

const LIMITS = {
  requestsPerIp: { window: 60, max: 100000 },
  signInPerAccountAndIp: { window: 600, max: 3 },
  signInPerIp: { window: 600, max: 1000 },
  signInPerAccount: { window: 3600, max: 6, spacingMs: SPACING_MS, maxWaitMs: 600 },
  resetPerAccountAndIp: { window: 3600, max: 2 },
  resetPerAccount: { window: 3600, max: 4 },
  resetPerIp: { window: 60, max: 1000 },
};

let identity: Identity;
let app: Express;
const emails: string[] = [];
// Los contadores viven en la base: cada corrida usa un rango de IP propio, al azar, para no heredar los de la anterior.
const runBase = 1 + Math.floor(Math.random() * 200);
const runSub = Math.floor(Math.random() * 250);
let nextIp = 0;
/** Cada llamada es una IP distinta (el servidor confía en un proxy: `TRUST_PROXY=1`). */
const freshIp = () => `172.${runBase % 16 + 16}.${runSub + Math.floor(nextIp / 250)}.${(nextIp++ % 250) + 1}`;

const newEmail = (name: string) => {
  const email = `${name}-${randomUUID().slice(0, 8)}@test.local`;
  emails.push(email);
  return email;
};
const newUser = async (name: string) => {
  const email = newEmail(name);
  await identity.createUser({ email, password: PASSWORD, name });
  return email;
};
const wrong = () => `t-${randomBytes(12).toString('hex')}`;
const signIn = (email: string, ip: string, password = PASSWORD) =>
  request(app).post('/api/auth/sign-in/email').set('Origin', ORIGIN).set('X-Forwarded-For', ip).send({ email, password });
const askReset = (email: string, ip: string) =>
  request(app).post('/api/auth/request-password-reset').set('Origin', ORIGIN).set('X-Forwarded-For', ip)
    .send({ email, redirectTo: `${ORIGIN}/restablecer` });
const mailsTo = async (email: string) =>
  Number((await identity.pool.query('SELECT count(*) FROM auth.email_outbox WHERE to_email = $1', [email])).rows[0].count);
const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

beforeAll(async () => {
  process.env.TRUST_PROXY = '1';
  process.env.AUTH_BASE_URL = 'http://127.0.0.1:3100';
  process.env.AUTH_DATABASE_URL ??= 'postgresql://miclub_auth@localhost:55460/miclub_test';
  process.env.BETTER_AUTH_SECRET = TEST_AUTH_SECRET;
  identity = createIdentity({ env: readAuthEnv()!, limits: LIMITS });
  app = createApp({
    identityHandler: identity.handler,
    auth: { runtimeClient: runtime, keys: identity.keys, sessionAlive: (sid) => identity.sessionAlive(sid), identity, frontendUrl: ORIGIN },
  });
});

afterAll(async () => {
  for (const table of ['session', 'account']) {
    await db.$executeRawUnsafe(`DELETE FROM auth."${table}" WHERE "userId" IN (SELECT id FROM auth."user" WHERE email = ANY($1))`, emails);
  }
  await db.$executeRawUnsafe('DELETE FROM auth.email_outbox WHERE to_email = ANY($1)', emails);
  await db.$executeRawUnsafe('DELETE FROM auth."user" WHERE email = ANY($1)', emails);
  await identity.close();
  await db.$disconnect();
  await runtime.$disconnect();
});

describe('ingreso', () => {
  it('quien falla con el mail de otro se bloquea a sí mismo, no a la víctima', async () => {
    const victim = await newUser('victima');
    const attacker = freshIp();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await signIn(victim, attacker, wrong())).status);
    expect(statuses).toEqual([401, 401, 401, 429, 429, 429]);

    // La víctima, desde su propia IP, entra igual.
    expect((await signIn(victim, freshIp())).status).toBe(200);
    // Y desde la IP del atacante sigue bloqueada la cuenta ajena, no las demás cuentas.
    const other = await newUser('otra');
    expect((await signIn(other, attacker)).status).toBe(200);
  });

  it('un ingreso correcto no suma al contador', async () => {
    const email = await newUser('correcto');
    const ip = freshIp();
    for (let i = 0; i < 8; i++) expect((await signIn(email, ip)).status).toBe(200);
    const failures: number[] = [];
    for (let i = 0; i < 4; i++) failures.push((await signIn(email, ip, wrong())).status);
    expect(failures).toEqual([401, 401, 401, 429]);
  });

  it('el tope estricto es atómico: pedidos en paralelo no lo exceden', async () => {
    const email = await newUser('paralelo');
    const ip = freshIp();
    const results = await Promise.all(Array.from({ length: 15 }, () => signIn(email, ip, wrong())));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 401).length).toBe(3);
    expect(statuses.filter((s) => s === 429).length).toBe(12);
  });

  it('el tope por cuenta demora, no bloquea: con la fuerza bruta distribuida la víctima entra, más lenta', async () => {
    const victim = await newUser('distribuida');
    // Doce IPs distintas, una falla cada una: ninguna pasa su tope estricto.
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await signIn(victim, freshIp(), wrong())).status);
    expect(statuses).not.toContain(429);

    const started = Date.now();
    const res = await signIn(victim, freshIp());
    const elapsed = Date.now() - started;
    expect(res.status).toBe(200);
    expect(elapsed).toBeGreaterThanOrEqual(SPACING_MS);
  });

  it('una cuenta inexistente se comporta igual que una real, y el tope no revela cuál existe', { timeout: 30_000 }, async () => {
    const real = await newUser('real');
    const ghost = newEmail('fantasma');
    const run = async (email: string) => {
      const out: number[] = [];
      const ip = freshIp();
      for (let i = 0; i < 5; i++) out.push((await signIn(email, ip, wrong())).status);
      for (let i = 0; i < 8; i++) out.push((await signIn(email, freshIp(), wrong())).status);
      return out;
    };
    const a = await run(real);
    const b = await run(ghost);
    expect(a).toEqual(b);
    expect(a).not.toContain(200);
  });
});

describe('limpieza de contadores', () => {
  const exists = async (key: string) =>
    (await identity.pool.query('SELECT 1 FROM auth.attempt_counter WHERE key = $1', [key])).rowCount === 1;
  const stale = `test:stale:${randomUUID()}`;
  const live = `test:live:${randomUUID()}`;

  it('borra los contadores vencidos y deja los vigentes', async () => {
    await identity.pool.query(
      `INSERT INTO auth.attempt_counter (key, window_start, count) VALUES ($1, now() - interval '3 hours', 5), ($2, now() - interval '5 minutes', 5)`,
      [stale, live],
    );
    await identity.pool.query(
      `INSERT INTO auth."rateLimit" ("key", "count", "lastRequest") VALUES ($1, 1, $2), ($3, 1, $4)`,
      [`test:rl-stale:${stale}`, Date.now() - 3 * 3600_000, `test:rl-live:${live}`, Date.now()],
    );
    expect(await identity.purgeAttempts()).toBeGreaterThanOrEqual(1);
    expect(await exists(stale)).toBe(false);
    expect(await exists(live)).toBe(true);
    const limits = await identity.pool.query('SELECT "key" FROM auth."rateLimit" WHERE "key" LIKE $1', ['test:rl-%']);
    expect(limits.rows.map((r) => r.key)).toEqual([`test:rl-live:${live}`]);
    await identity.pool.query('DELETE FROM auth.attempt_counter WHERE key = $1', [live]);
    await identity.pool.query('DELETE FROM auth."rateLimit" WHERE "key" LIKE $1', ['test:rl-%']);
  });

  it('corre sola y periódicamente, y close() la detiene', async () => {
    const own = createIdentity({ env: readAuthEnv()!, limits: LIMITS });
    const old = `test:periodic:${randomUUID()}`;
    try {
      own.startCleanup(40);
      await own.pool.query("INSERT INTO auth.attempt_counter (key, window_start, count) VALUES ($1, now() - interval '3 hours', 1)", [old]);
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(await exists(old)).toBe(false);
    } finally {
      await own.close();
    }
    // Detenida: cerrada la conexión no quedan pedidos pendientes (si siguiera corriendo, fallaría y lo registraría).
    await new Promise((resolve) => setTimeout(resolve, 150));
  });
});

describe('recuperación de contraseña', () => {
  it('quien pide recuperaciones con el mail de otro agota las suyas, no las de la víctima', async () => {
    const victim = await newUser('recupera');
    const attacker = freshIp();
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await askReset(victim, attacker)).status);
    expect(statuses).toEqual([200, 200, 429, 429]);

    const before = await mailsTo(victim);
    expect((await askReset(victim, freshIp())).status).toBe(200);
    await settle();
    expect(await mailsTo(victim)).toBe(before + 1);
  });

  it('desde muchas IPs el tope por cuenta limita los mails, pero la víctima sigue recibiendo uno por minuto', async () => {
    const victim = await newUser('inundada');
    for (let i = 0; i < 10; i++) expect((await askReset(victim, freshIp())).status).toBe(200);
    await settle();
    // 4 por el tope de la cuenta, y a partir de ahí a lo sumo 1 por minuto: no 10.
    const sent = await mailsTo(victim);
    expect(sent).toBeGreaterThanOrEqual(4);
    expect(sent).toBeLessThanOrEqual(5);
    // La respuesta es la misma para una cuenta que no existe.
    const ghost = await askReset(newEmail('nadie'), freshIp());
    const real = await askReset(victim, freshIp());
    expect(ghost.status).toBe(real.status);
    expect(ghost.body).toEqual(real.body);
  });
});
