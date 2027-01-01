import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { readAuthEnv } from '../../config/auth';
import { adminClient, GENEROUS_LIMITS, randomSecret, runtimeClient, TEST_AUTH_SECRET } from '../../testing/helpers';
import { createIdentity, type Identity, type IdentityOptions } from './identity';
import { reserveAttempt, revertAttempt } from './secondFactorLock';

/** Segundo factor opcional (TOTP + códigos de recuperación), de punta a punta contra Postgres real. */
const db = adminClient();
const runtime = runtimeClient();
const PASSWORD = randomSecret();
const ORIGIN = 'http://localhost:5173';
const LIMITS = { ...GENEROUS_LIMITS, twoFactorPerIp: { window: 60, max: 100000 } };

let identity: Identity;
let app: Express;
const emails: string[] = [];
const identities: Identity[] = [];

function start(options: Partial<IdentityOptions> = {}) {
  const made = createIdentity({ env: readAuthEnv()!, limits: LIMITS, ...options });
  identities.push(made);
  const server = createApp({
    identityHandler: made.handler,
    auth: { runtimeClient: runtime, keys: made.keys, sessionAlive: (sid) => made.sessionAlive(sid), identity: made, frontendUrl: ORIGIN },
  });
  return { identity: made, app: server };
}

/** TOTP (RFC 6238, SHA-1, 6 dígitos, 30 s), como lo calcula una app de autenticación desde la URI. */
function totp(uri: string, step = 0): string {
  const base32 = new URL(uri).searchParams.get('secret')!;
  const bits = [...base32].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + step));
  const mac = createHmac('sha1', key).update(counter).digest();
  const offset = mac[mac.length - 1]! & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
const wrongCode = (uri: string) => String((Number(totp(uri)) + 500_000) % 1_000_000).padStart(6, '0');

/** Un navegador: guarda sus cookies. */
function browser(on: Express = app) {
  const agent = request.agent(on);
  const post = (path: string, body: object = {}) => agent.post(`/api/auth${path}`).set('Origin', ORIGIN).send(body);
  return {
    post,
    get: (path: string) => agent.get(`/api/auth${path}`).set('Origin', ORIGIN),
    signIn: (email: string, password = PASSWORD) => post('/sign-in/email', { email, password }),
    session: async () => (await agent.get('/api/auth/get-session').set('Origin', ORIGIN)).body,
  };
}

const cookiesOf = (res: request.Response): string[] => {
  const set = res.headers['set-cookie'] as unknown;
  return Array.isArray(set) ? (set as string[]) : [];
};

async function newUser(name: string): Promise<string> {
  const email = `${name}-${randomUUID().slice(0, 8)}@test.local`;
  emails.push(email);
  await identity.createUser({ email, password: PASSWORD, name });
  return email;
}

/** Cuenta con el segundo factor ya activado. */
async function enrolled(name: string) {
  const email = await newUser(name);
  const b = browser();
  await b.signIn(email).expect(200);
  const enable = await b.post('/two-factor/enable', { password: PASSWORD }).expect(200);
  const uri = enable.body.totpURI as string;
  await b.post('/two-factor/verify-totp', { code: totp(uri) }).expect(200);
  await forgetUsedCodes();
  return { email, uri, backupCodes: enable.body.backupCodes as string[], device: b };
}

/** Como si hubiera pasado la ventana: un código TOTP ya usado vuelve a servir. */
const forgetUsedCodes = () => db.$executeRawUnsafe("DELETE FROM auth.attempt_counter WHERE key LIKE '2fa:used:%'");

/** Ingreso hasta el segundo paso. */
async function challenge(email: string, on?: Express) {
  await forgetUsedCodes();
  const b = browser(on);
  const res = await b.signIn(email).expect(200);
  expect(res.body).toMatchObject({ twoFactorRedirect: true });
  return b;
}

const trustedLogins = async (email: string) => Number((await identity.pool.query(
  `SELECT count(*) FROM auth.trusted_login WHERE account_key = encode(sha256(convert_to($1, 'UTF8')), 'hex')`, [email],
)).rows[0].count);

beforeAll(() => {
  process.env.AUTH_BASE_URL = 'http://127.0.0.1:3100';
  process.env.BETTER_AUTH_SECRET = TEST_AUTH_SECRET;
  // La activación está apagada por defecto.
  process.env.AUTH_TWO_FACTOR_ENABLED = 'true';
  ({ identity, app } = start());
});

afterAll(async () => {
  delete process.env.AUTH_TWO_FACTOR_ENABLED;
  for (const table of ['session', 'account', 'twoFactor']) {
    await db.$executeRawUnsafe(`DELETE FROM auth."${table}" WHERE "userId" IN (SELECT id FROM auth."user" WHERE email = ANY($1))`, emails);
  }
  await db.$executeRawUnsafe('DELETE FROM auth.email_outbox WHERE to_email = ANY($1)', emails);
  await db.$executeRawUnsafe('DELETE FROM auth."user" WHERE email = ANY($1)', emails);
  await Promise.all(identities.map((i) => i.close()));
  await Promise.all([db.$disconnect(), runtime.$disconnect()]);
});

describe('activar el segundo factor', () => {
  it('es opcional: sin activarlo, el ingreso es el de siempre', async () => {
    const email = await newUser('sin');
    const b = browser();
    const res = await b.signIn(email).expect(200);
    expect(res.body.twoFactorRedirect).toBeUndefined();
    expect((await b.session()).user.email).toBe(email);
  });

  it('pide la contraseña, no queda activo hasta el primer código, guarda cifrado y corta las otras sesiones', async () => {
    const email = await newUser('alta');
    const other = browser();
    await other.signIn(email).expect(200);
    const b = browser();
    await b.signIn(email).expect(200);
    await b.post('/two-factor/enable', { password: randomSecret() }).expect(400);
    const enable = await b.post('/two-factor/enable', { password: PASSWORD }).expect(200);
    expect(enable.body.backupCodes).toHaveLength(10);
    expect(await b.session()).toMatchObject({ twoFactorAvailable: true });
    expect((await b.session()).user.twoFactorEnabled).toBeFalsy();

    const { rows } = await identity.pool.query(
      'SELECT t.secret, t."backupCodes" AS codes FROM auth."twoFactor" t JOIN auth."user" u ON u.id = t."userId" WHERE u.email = $1', [email],
    );
    const plain = new URL(enable.body.totpURI).searchParams.get('secret')!;
    expect(JSON.stringify(rows[0])).not.toContain(plain);
    for (const code of enable.body.backupCodes) expect(rows[0].codes).not.toContain(code);
    expect(rows[0].secret).toMatch(/^[0-9a-f]{80,}$/);

    const verified = await b.post('/two-factor/verify-totp', { code: totp(enable.body.totpURI) }).expect(200);
    expect(verified.body.token).toBeNull();
    expect((await b.session()).user.twoFactorEnabled).toBe(true);
    expect(await other.session()).toBeNull();
  });
});

describe('ingreso con segundo paso', () => {
  it('la contraseña sola no abre sesión ni marca el dispositivo; con el código, cookie HttpOnly y sin token en el body', async () => {
    const { email, uri } = await enrolled('ingreso');
    await db.$executeRawUnsafe('DELETE FROM auth.trusted_login');
    const b = browser();
    const first = await b.signIn(email).expect(200);
    expect(first.body).toEqual({ twoFactorRedirect: true, twoFactorMethods: ['totp'] });
    expect(cookiesOf(first).join(';')).not.toContain('miclub_device');
    expect(await trustedLogins(email)).toBe(0);
    expect(await b.session()).toBeNull();
    await b.get('/token').expect(401);

    const second = await b.post('/two-factor/verify-totp', { code: totp(uri) }).expect(200);
    expect(second.body.token).toBeNull();
    const sessionCookie = cookiesOf(second).find((c) => c.includes('session_token=') && !c.includes('Max-Age=0'))!;
    expect(sessionCookie).toMatch(/HttpOnly/i);
    expect(sessionCookie).toMatch(/SameSite=Lax/i);
    expect(cookiesOf(second).join(';')).toContain('miclub_device');
    expect(await trustedLogins(email)).toBeGreaterThan(0);
    expect((await b.get('/token').expect(200)).body.token).toEqual(expect.any(String));
  });

  it('un código de recuperación sirve una sola vez', async () => {
    const { email, backupCodes } = await enrolled('respaldo');
    const first = await challenge(email);
    const res = await first.post('/two-factor/verify-backup-code', { code: backupCodes[0] }).expect(200);
    expect(res.body.token).toBeNull();
    expect((await first.session()).user.email).toBe(email);
    const second = await challenge(email);
    await second.post('/two-factor/verify-backup-code', { code: backupCodes[0] }).expect(401);
    await second.post('/two-factor/verify-backup-code', { code: backupCodes[1] }).expect(200);
  });

  it('cinco códigos malos queman el desafío y frenan el código de la app un minuto', async () => {
    const { email, uri } = await enrolled('limite');
    const first = await challenge(email);
    for (let i = 0; i < 5; i += 1) await first.post('/two-factor/verify-totp', { code: wrongCode(uri) }).expect(401);
    const early = await first.post('/two-factor/verify-totp', { code: totp(uri) }).expect(429);
    expect(Number(early.headers['retry-after'])).toBeLessThanOrEqual(60);
    // Pasada la espera, el desafío sigue quemado.
    await unlock(email);
    const spent = await first.post('/two-factor/verify-totp', { code: totp(uri) });
    expect(spent.status).toBe(400);
    expect(await first.session()).toBeNull();
  });

  it('el segundo paso tiene además límite por IP', async () => {
    const limited = start({ limits: { ...LIMITS, twoFactorPerIp: { window: 60, max: 2 } } });
    await db.$executeRawUnsafe("DELETE FROM auth.attempt_counter WHERE key LIKE 'rl:%'");
    const b = browser(limited.app);
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) statuses.push((await b.post('/two-factor/verify-totp', { code: '000000' })).status);
    expect(statuses.slice(0, 2)).toEqual([401, 401]);
    expect(statuses.slice(2)).toEqual([429, 429]);
    await db.$executeRawUnsafe("DELETE FROM auth.attempt_counter WHERE key LIKE 'rl:%'");
  });

  it('con el tope por IP lleno, quien ya puso bien la contraseña termina; sin un desafío vigente, no', async () => {
    const { email, uri } = await enrolled('lleno');
    const limited = start({ limits: { ...LIMITS, twoFactorPerIp: { window: 60, max: 1 } } });
    const mine = await challenge(email, limited.app);
    await db.$executeRawUnsafe("DELETE FROM auth.attempt_counter WHERE key LIKE 'rl:%'");
    const other = browser(limited.app);
    await other.post('/two-factor/verify-totp', { code: '000000' }).expect(401);
    await other.post('/two-factor/verify-totp', { code: '000000' }).expect(429);
    await other.post('/two-factor/verify-totp', { code: totp(uri) }).set('Cookie', 'better-auth.two_factor=inventado.firma').expect(429);
    await mine.post('/two-factor/verify-totp', { code: totp(uri) }).expect(200);
    expect(await mine.session()).not.toBeNull();
    await db.$executeRawUnsafe("DELETE FROM auth.attempt_counter WHERE key LIKE 'rl:%'");
  });

  it('no hay códigos por mail ni SMS', async () => {
    await browser().post('/two-factor/send-otp').expect(404);
    await browser().post('/two-factor/verify-otp', { code: '000000' }).expect(404);
  });
});

describe('dispositivo de confianza y revocación', () => {
  async function trusting(name: string) {
    const account = await enrolled(name);
    const b = await challenge(account.email);
    await b.post('/two-factor/verify-totp', { code: totp(account.uri), trustDevice: true }).expect(200);
    await b.post('/sign-out').expect(200);
    const again = await b.signIn(account.email).expect(200);
    expect(again.body.twoFactorRedirect).toBeUndefined();
    return { ...account, trusted: b };
  }

  it('cambiar la contraseña olvida los dispositivos de confianza y no devuelve el token de sesión', async () => {
    const { email, trusted } = await trusting('cambia');
    const next = randomSecret();
    const changed = await trusted.post('/change-password', { currentPassword: PASSWORD, newPassword: next }).expect(200);
    expect(changed.body.token).toBeNull();
    await trusted.post('/sign-out').expect(200);
    expect((await trusted.signIn(email, next).expect(200)).body.twoFactorRedirect).toBe(true);
  });

  it('recuperar la contraseña también, y sigue pidiendo el segundo paso', async () => {
    const { email, trusted } = await trusting('recupera');
    await trusted.post('/request-password-reset', { email, redirectTo: `${ORIGIN}/restablecer` }).expect(200);
    await new Promise((r) => setTimeout(r, 400));
    const { rows } = await identity.pool.query('SELECT link FROM auth.email_outbox WHERE to_email = $1 ORDER BY created_at DESC LIMIT 1', [email]);
    const next = randomSecret();
    await trusted.post('/reset-password', { token: rows[0].link.split('#')[1], newPassword: next }).expect(200);
    expect((await trusted.signIn(email, next).expect(200)).body.twoFactorRedirect).toBe(true);
  });

  it('desactivarlo pide la contraseña, borra el secreto y corta las otras sesiones', async () => {
    const { email, uri, device } = await enrolled('baja');
    const other = await challenge(email);
    await other.post('/two-factor/verify-totp', { code: totp(uri) }).expect(200);
    await device.post('/two-factor/disable', { password: randomSecret() }).expect(400);
    expect((await other.session()).user.email).toBe(email);
    await device.post('/two-factor/disable', { password: PASSWORD }).expect(200);
    expect((await device.session()).user.twoFactorEnabled).toBe(false);
    expect(await other.session()).toBeNull();
    const { rowCount } = await identity.pool.query(
      'SELECT 1 FROM auth."twoFactor" t JOIN auth."user" u ON u.id = t."userId" WHERE u.email = $1', [email],
    );
    expect(rowCount).toBe(0);
    expect((await browser().signIn(email).expect(200)).body.twoFactorRedirect).toBeUndefined();
  });
});

describe('rotación del secreto', () => {
  it('después de volver a cifrar, el segundo factor funciona sin el secreto viejo', async () => {
    await enrolled('rota-mala');
    const { email, uri, backupCodes } = await enrolled('rota');
    const fresh = randomBytes(32).toString('hex');
    const env = readAuthEnv()!;
    const both = start({ env: { ...env, secrets: [{ version: 2, value: fresh }, { version: 1, value: TEST_AUTH_SECRET }] } });
    const first = await both.identity.reencryptTwoFactor();
    expect(first.changed).toBeGreaterThan(0);
    expect(first.pending).toBe(0);
    expect(await both.identity.reencryptTwoFactor()).toEqual({ changed: 0, pending: 0 });
    // Una fila que no se puede descifrar queda contada: no se informa éxito.
    await db.$executeRawUnsafe(`UPDATE auth."twoFactor" SET secret = 'roto' WHERE "userId" = (SELECT id FROM auth."user" WHERE email = $1)`, emails.at(-2));
    expect((await both.identity.reencryptTwoFactor()).pending).toBe(1);
    const only = start({ env: { ...env, secret: fresh, secrets: [{ version: 2, value: fresh }] } });
    const b = await challenge(email, only.app);
    await b.post('/two-factor/verify-totp', { code: totp(uri) }).expect(200);
    const c = await challenge(email, only.app);
    await c.post('/two-factor/verify-backup-code', { code: backupCodes[0] }).expect(200);
  });
});

/** N navegadores de la misma cuenta, cada uno con su desafío. */
async function challenges(email: string, n: number) {
  const all = [];
  for (let i = 0; i < n; i += 1) all.push(await challenge(email));
  return all;
}
const events = async (email: string) => (await identity.pool.query<{ event: string }>(
  'SELECT e.event FROM auth.security_event e JOIN auth."user" u ON u.id = e.user_id WHERE u.email = $1 ORDER BY e.id', [email],
)).rows.map((r) => r.event);

/** Como si hubiera pasado la espera. */
const unlock = (email: string) => identity.pool.query(
  `UPDATE auth.second_factor_guard SET locked_until = now() - interval '1 second'
   WHERE user_id = (SELECT id FROM auth."user" WHERE email = $1)`, [email],
);
const lockSeconds = async (email: string) => (await identity.pool.query<{ s: number }>(
  `SELECT round(extract(epoch FROM g.locked_until - now()))::int AS s FROM auth.second_factor_guard g
   JOIN auth."user" u ON u.id = g.user_id WHERE u.email = $1`, [email],
)).rows[0]!.s;
const subjects = async (email: string) => (await identity.pool.query<{ subject: string; body: string }>(
  'SELECT subject, body FROM email_outbox WHERE to_email = $1 ORDER BY created_at', [email],
)).rows;

describe('tope por cuenta con pedidos en paralelo', () => {
  it.each([
    ['verify-totp', 'INVALID_CODE', 5, (i: number) => String(100_000 + i)],
    ['verify-backup-code', 'INVALID_BACKUP_CODE', 10, (i: number) => `nada${i}-nada${i}`],
  ])('%s: 25 desafíos a la vez dan a lo sumo los intentos del tope', { timeout: 60_000 }, async (path, evaluated, max, code) => {
    const { email } = await enrolled('rafaga');
    const browsers = await challenges(email, 25);
    const results = await Promise.all(browsers.map((b, i) => b.post(`/two-factor/${path}`, { code: code(i) })));
    expect(results.filter((r) => r.body.code === evaluated).length).toBeLessThanOrEqual(max);
    expect(results.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(25 - max);
  });
});

describe('códigos incorrectos: espera creciente, auditoría y aviso', () => {
  it('la espera crece, se audita cada bloqueo, sale un solo mail y el código de recuperación sigue sirviendo', { timeout: 60_000 }, async () => {
    const { email, uri, backupCodes } = await enrolled('espera');
    const trusted = await challenge(email);
    await trusted.post('/two-factor/verify-totp', { code: totp(uri, 1), trustDevice: true }).expect(200);
    await trusted.post('/sign-out').expect(200);
    const fail = async (n: number) => {
      for (const b of await challenges(email, n)) await b.post('/two-factor/verify-totp', { code: wrongCode(uri) }).expect(401);
    };
    for (const expected of [60, 300, 900, 3600, 3600]) {
      await fail(5);
      expect(Math.abs((await lockSeconds(email)) - expected)).toBeLessThanOrEqual(5);
      const blocked = await challenge(email);
      await blocked.post('/two-factor/verify-totp', { code: totp(uri) }).expect(429);
      await unlock(email);
    }
    expect((await events(email)).filter((e) => e === 'two_factor.locked')).toHaveLength(5);
    const warnings = (await subjects(email)).filter((m) => m.subject === 'Varios códigos incorrectos en tu cuenta');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.body).toMatch(/Si no fuiste vos/);

    await fail(5);
    const owner = await challenge(email);
    await owner.post('/two-factor/verify-backup-code', { code: backupCodes[0] }).expect(200);
    // El dispositivo de confianza entra sin que se le pida el código.
    expect((await trusted.signIn(email).expect(200)).body.twoFactorRedirect).toBeUndefined();
  });

  it('diez códigos de recuperación malos también se anotan y avisan, sin frenar el código de la app', async () => {
    const { email, uri } = await enrolled('recupero');
    for (const b of await challenges(email, 10)) await b.post('/two-factor/verify-backup-code', { code: 'nadaa-nadaa' }).expect(401);
    await (await challenge(email)).post('/two-factor/verify-backup-code', { code: 'nadaa-nadaa' }).expect(429);
    expect(await events(email)).toContain('two_factor.locked');
    expect((await subjects(email)).filter((m) => m.subject === 'Varios códigos incorrectos en tu cuenta')).toHaveLength(1);
    await (await challenge(email)).post('/two-factor/verify-totp', { code: totp(uri, 1) }).expect(200);
  });

  it('deshacer un intento que no se respondió no saca la espera que puso otro', async () => {
    const { email } = await enrolled('deshacer');
    const { rows: [user] } = await identity.pool.query<{ id: string }>('SELECT id FROM auth."user" WHERE email = $1', [email]);
    for (let i = 0; i < 3; i += 1) await reserveAttempt(identity.pool, user!.id);
    const fourth = await reserveAttempt(identity.pool, user!.id);
    const fifth = await reserveAttempt(identity.pool, user!.id);
    expect([fourth.locks, fifth.locks]).toEqual([false, true]);
    await revertAttempt(identity.pool, user!.id, fourth.locks);
    expect((await reserveAttempt(identity.pool, user!.id)).waitSeconds).toBeGreaterThan(50);
    // El que puso la espera sí la saca.
    await revertAttempt(identity.pool, user!.id, fifth.locks);
    expect((await reserveAttempt(identity.pool, user!.id)).waitSeconds).toBeUndefined();
  });

  it('un desafío vencido no gasta intentos de la cuenta', async () => {
    const { email, uri } = await enrolled('vencido');
    const stale = await challenge(email);
    await identity.pool.query(
      `UPDATE auth.verification SET "expiresAt" = now() - interval '1 minute'
       WHERE value = (SELECT id::text FROM auth."user" WHERE email = $1)`, [email],
    );
    for (let i = 0; i < 6; i += 1) {
      const { status } = await stale.post('/two-factor/verify-totp', { code: wrongCode(uri) });
      expect(status).toBeLessThan(429);
      expect(status).toBeGreaterThanOrEqual(400);
    }
    await (await challenge(email)).post('/two-factor/verify-totp', { code: totp(uri, 1) }).expect(200);
  });

  it('un acierto vuelve la espera a cero', async () => {
    const { email, uri, backupCodes } = await enrolled('acierta');
    for (const b of await challenges(email, 4)) await b.post('/two-factor/verify-totp', { code: wrongCode(uri) }).expect(401);
    await (await challenge(email)).post('/two-factor/verify-backup-code', { code: backupCodes[0] }).expect(200);
    await (await challenge(email)).post('/two-factor/verify-totp', { code: totp(uri, 1) }).expect(200);
    for (const b of await challenges(email, 4)) await b.post('/two-factor/verify-totp', { code: wrongCode(uri) }).expect(401);
    await (await challenge(email)).post('/two-factor/verify-totp', { code: wrongCode(uri) }).expect(401);
  });

  it('activar, regenerar y desactivar se avisan por mail', async () => {
    const { email, device } = await enrolled('avisos');
    await device.post('/two-factor/generate-backup-codes', { password: PASSWORD }).expect(200);
    await device.post('/two-factor/disable', { password: PASSWORD }).expect(200);
    expect((await subjects(email)).map((m) => m.subject)).toEqual([
      'Se activó el segundo factor en tu cuenta',
      'Se generaron códigos de recuperación nuevos',
      'Se desactivó el segundo factor en tu cuenta',
    ]);
  });

  it('avisa a lo sumo tres veces por día el mismo cambio, y repetirlo no tapa la desactivación', { timeout: 60_000 }, async () => {
    const { email, device } = await enrolled('tope-avisos');
    const regenerate = () => device.post('/two-factor/generate-backup-codes', { password: PASSWORD }).expect(200);
    const codes = async () => (await subjects(email)).filter((m) => m.subject === 'Se generaron códigos de recuperación nuevos');
    // Varios a la vez: cada uno ocupa su lugar, así que igual salen tres y uno solo dice que es el último.
    await Promise.all(Array.from({ length: 5 }, regenerate));
    for (let i = 0; i < 3; i += 1) await regenerate();
    expect(await codes()).toHaveLength(3);
    expect((await codes()).filter((m) => m.body.includes('no te avisamos hasta mañana'))).toHaveLength(1);
    const events = async () => (await identity.pool.query(
      `SELECT 1 FROM security_event e JOIN "user" u ON u.id = e.user_id WHERE u.email = $1`, [email],
    )).rowCount;
    expect(await events()).toBe(9);
    // Al día siguiente vuelve a avisar.
    await db.$executeRawUnsafe(
      `UPDATE auth.security_event SET created_at = created_at - interval '25 hours' WHERE user_id = (SELECT id FROM auth."user" WHERE email = $1)`, email,
    );
    for (let i = 0; i < 7; i += 1) await regenerate();
    expect(await codes()).toHaveLength(6);
    // Con el cupo de códigos agotado, desactivar se avisa igual.
    await device.post('/two-factor/disable', { password: PASSWORD }).expect(200);
    expect((await subjects(email)).map((m) => m.subject)).toContain('Se desactivó el segundo factor en tu cuenta');
  });

  it('el secreto no se puede volver a leer: get-totp-uri no existe', async () => {
    const { device } = await enrolled('secreto');
    await device.post('/two-factor/get-totp-uri', { password: PASSWORD }).expect(404);
  });
});

describe('la sesión abierta y el ingreso tienen contadores aparte', () => {
  it('con una sesión robada no se puede frenar el ingreso de la persona', { timeout: 60_000 }, async () => {
    const { email, uri, device } = await enrolled('robada');
    for (let i = 0; i < 10; i += 1) await device.post('/two-factor/verify-totp', { code: wrongCode(uri) }).expect(401);
    await device.post('/two-factor/verify-totp', { code: wrongCode(uri) }).expect(429);
    await device.post('/two-factor/verify-backup-code', { code: 'nadaa-nadaa' }).expect(429);
    const owner = await challenge(email);
    await owner.post('/two-factor/verify-totp', { code: totp(uri) }).expect(200);
    // Y una sesión nueva tampoco hereda el freno de la robada.
    await forgetUsedCodes();
    await owner.post('/two-factor/verify-totp', { code: totp(uri) }).expect(200);
  });

  it('frenar el ingreso no frena a quien ya está adentro', { timeout: 60_000 }, async () => {
    const { email, uri, device } = await enrolled('adentro');
    for (const b of await challenges(email, 5)) await b.post('/two-factor/verify-totp', { code: wrongCode(uri) }).expect(401);
    const locked = await challenge(email);
    await locked.post('/two-factor/verify-totp', { code: totp(uri) }).expect(429);
    await device.post('/two-factor/verify-totp', { code: totp(uri) }).expect(200);
  });
});

describe('cada código TOTP sirve una sola vez', () => {
  it('dos pedidos a la vez con el mismo código abren una sola sesión', async () => {
    const { email, uri } = await enrolled('repetido');
    const [a, b] = await challenges(email, 2);
    const code = totp(uri);
    const results = await Promise.all([a!, b!].map((x) => x.post('/two-factor/verify-totp', { code })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    // Y después tampoco (sin olvidar los códigos usados).
    const c = browser();
    await c.signIn(email).expect(200);
    await c.post('/two-factor/verify-totp', { code }).expect(401);
    await c.post('/two-factor/verify-totp', { code: totp(uri, 1) }).expect(200);
  });
});

describe('contraseña con la sesión abierta', () => {
  it.each(['enable', 'disable', 'generate-backup-codes'])('%s: tope por cuenta, aunque lleguen juntos', async (path) => {
    const { device } = await enrolled('clave');
    const results = await Promise.all(Array.from({ length: 25 }, () => device.post(`/two-factor/${path}`, { password: randomSecret() })));
    expect(results.filter((r) => r.status !== 429).length).toBeLessThanOrEqual(10);
    await device.post(`/two-factor/${path}`, { password: PASSWORD }).expect(429);
  });
});

describe('sin activar', () => {
  it('un código de recuperación no se gasta ni corta sesiones', async () => {
    const email = await newUser('pendiente');
    const other = browser();
    await other.signIn(email).expect(200);
    const b = browser();
    await b.signIn(email).expect(200);
    const enable = await b.post('/two-factor/enable', { password: PASSWORD }).expect(200);
    await b.post('/two-factor/verify-backup-code', { code: enable.body.backupCodes[0] }).expect(400);
    expect((await other.session()).user.email).toBe(email);
    await b.post('/two-factor/verify-totp', { code: totp(enable.body.totpURI) }).expect(200);
    const later = await challenge(email);
    await later.post('/two-factor/verify-backup-code', { code: enable.body.backupCodes[0] }).expect(200);
  });
});

describe('el token de sesión no sale en ningún body', () => {
  it('ni en get-session ni en list-sessions', async () => {
    const email = await newUser('tokens');
    const b = browser();
    await b.signIn(email).expect(200);
    const current = (await b.get('/get-session').expect(200)).body;
    expect(current.session.id).toEqual(expect.any(String));
    expect(current.session.token).toBeUndefined();
    const list = (await b.get('/list-sessions').expect(200)).body;
    expect(list.length).toBeGreaterThan(0);
    for (const session of list) expect(session.token).toBeUndefined();
    await b.post('/revoke-other-sessions').expect(200);
  });
});

describe('auditoría', () => {
  it('activar, regenerar, usar un código de recuperación y desactivar quedan anotados, sin secretos', async () => {
    const { email, device } = await enrolled('audita');
    const again = await device.post('/two-factor/generate-backup-codes', { password: PASSWORD }).expect(200);
    const b = await challenge(email);
    await b.post('/two-factor/verify-backup-code', { code: again.body.backupCodes[0] }).expect(200);
    await b.post('/two-factor/disable', { password: PASSWORD }).expect(200);
    expect(await events(email)).toEqual(['two_factor.enabled', 'two_factor.backup_codes_regenerated', 'two_factor.backup_code_used', 'two_factor.disabled']);
    const { rows } = await identity.pool.query('SELECT * FROM auth.security_event LIMIT 1');
    expect(Object.keys(rows[0]).sort()).toEqual(['actor', 'created_at', 'event', 'id', 'reason', 'user_id']);
    await expect(identity.pool.query('DELETE FROM auth.security_event')).rejects.toThrow(/permission denied/);
    await expect(identity.pool.query("UPDATE auth.security_event SET event = 'x'")).rejects.toThrow(/permission denied/);
  });
});

describe('activación apagada (por defecto)', () => {
  it('no se puede activar, pero quien ya lo tiene sigue con segundo paso y puede desactivarlo', async () => {
    const already = await enrolled('previo');
    delete process.env.AUTH_TWO_FACTOR_ENABLED;
    const off = start();
    process.env.AUTH_TWO_FACTOR_ENABLED = 'true';

    const email = await newUser('apagado');
    const b = browser(off.app);
    await b.signIn(email).expect(200);
    // La web lo sabe sin pedir la contraseña, y no lo ofrece.
    expect(await b.session()).toMatchObject({ twoFactorAvailable: false });
    const res = await b.post('/two-factor/enable', { password: PASSWORD }).expect(403);
    expect(res.body.code).toBe('TWO_FACTOR_NOT_AVAILABLE');

    const c = await challenge(already.email, off.app);
    await c.post('/two-factor/verify-totp', { code: totp(already.uri) }).expect(200);
    expect(await c.session()).toMatchObject({ twoFactorAvailable: false, user: { twoFactorEnabled: true } });
    await c.post('/two-factor/generate-backup-codes', { password: PASSWORD }).expect(200);
    await c.post('/two-factor/disable', { password: PASSWORD }).expect(200);
  });

  it('solo se enciende con AUTH_TWO_FACTOR_ENABLED=true', () => {
    for (const value of [undefined, '', 'false', '1']) {
      expect(readAuthEnv({ ...process.env, AUTH_TWO_FACTOR_ENABLED: value })!.twoFactorEnrollment).toBe(false);
    }
  });
});
