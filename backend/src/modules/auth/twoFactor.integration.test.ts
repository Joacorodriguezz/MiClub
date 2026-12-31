import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { readAuthEnv } from '../../config/auth';
import { adminClient, GENEROUS_LIMITS, randomSecret, runtimeClient, TEST_AUTH_SECRET } from '../../testing/helpers';
import { createIdentity, type Identity, type IdentityOptions } from './identity';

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

  it('cinco códigos malos queman el desafío y diez seguidos bloquean la cuenta un rato', async () => {
    const { email, uri } = await enrolled('limite');
    const first = await challenge(email);
    for (let i = 0; i < 5; i += 1) await first.post('/two-factor/verify-totp', { code: wrongCode(uri) }).expect(401);
    const spent = await first.post('/two-factor/verify-totp', { code: totp(uri) });
    expect(spent.status).toBe(400);
    expect(await first.session()).toBeNull();
    const second = await challenge(email);
    // El tope por cuenta (10) cuenta todo pedido, incluido el del desafío quemado.
    for (let i = 0; i < 4; i += 1) await second.post('/two-factor/verify-totp', { code: wrongCode(uri) }).expect(401);
    const third = await challenge(email);
    await third.post('/two-factor/verify-totp', { code: totp(uri) }).expect(429);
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

describe('tope por cuenta con pedidos en paralelo', () => {
  it.each([
    ['verify-totp', 'INVALID_CODE', (i: number) => String(100_000 + i)],
    ['verify-backup-code', 'INVALID_BACKUP_CODE', (i: number) => `nada${i}-nada${i}`],
  ])('%s: 25 desafíos a la vez dan a lo sumo 10 intentos evaluados', { timeout: 60_000 }, async (path, evaluated, code) => {
    const { email, uri } = await enrolled('rafaga');
    const browsers = await challenges(email, 25);
    const results = await Promise.all(browsers.map((b, i) => b.post(`/two-factor/${path}`, { code: code(i) })));
    expect(results.filter((r) => r.body.code === evaluated).length).toBeLessThanOrEqual(10);
    expect(results.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(15);
    // Tampoco con el código bueno: la cuenta queda frenada hasta que pase la ventana.
    const after = await challenge(email);
    await after.post('/two-factor/verify-totp', { code: totp(uri) }).expect(429);
  });

  it('el tope es compartido entre los dos caminos y acertar no lo reinicia', { timeout: 60_000 }, async () => {
    const { email, uri, backupCodes } = await enrolled('compartido');
    for (const b of await challenges(email, 9)) await b.post('/two-factor/verify-totp', { code: wrongCode(uri) }).expect(401);
    const good = await challenge(email);
    await good.post('/two-factor/verify-backup-code', { code: backupCodes[0] }).expect(200);
    const last = await challenge(email);
    await last.post('/two-factor/verify-backup-code', { code: 'nadaa-nadaa' }).expect(401);
    const locked = await challenge(email);
    await locked.post('/two-factor/verify-totp', { code: totp(uri) }).expect(429);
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
    for (const b of await challenges(email, 10)) await b.post('/two-factor/verify-totp', { code: wrongCode(uri) }).expect(401);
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
  it.each(['enable', 'disable', 'get-totp-uri'])('%s: tope por cuenta, aunque lleguen juntos', async (path) => {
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
    expect(Object.keys(rows[0]).sort()).toEqual(['created_at', 'event', 'id', 'user_id']);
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
