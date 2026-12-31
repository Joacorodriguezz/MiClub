import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { readAuthEnv } from '../../config/auth';
import { adminClient, GENEROUS_LIMITS, randomSecret, runtimeClient, TEST_AUTH_SECRET } from '../../testing/helpers';
import { createIdentity, type Identity } from './identity';
import { runReset } from './resetTwoFactorCli';

/** `npm run auth:reset-2fa`: el reinicio del segundo factor por consola, contra Postgres real y con el rol de identidad. */
const db = adminClient();
const runtime = runtimeClient();
const PASSWORD = randomSecret();
const ORIGIN = 'http://localhost:5173';
const email = `perdio-${randomUUID().slice(0, 8)}@test.local`;
const plain = `sin2fa-${randomUUID().slice(0, 8)}@test.local`;
let identity: Identity;
let app: Express;
let userId: string;
const secrets: string[] = [PASSWORD];

beforeAll(async () => {
  process.env.AUTH_BASE_URL = 'http://127.0.0.1:3100';
  process.env.AUTH_DATABASE_URL ??= 'postgresql://miclub_auth@localhost:55460/miclub_test';
  process.env.BETTER_AUTH_SECRET = TEST_AUTH_SECRET;
  identity = createIdentity({
    env: { ...readAuthEnv()!, twoFactorEnrollment: true },
    limits: { ...GENEROUS_LIMITS, twoFactorPerIp: { window: 60, max: 100000 } },
  });
  app = createApp({
    identityHandler: identity.handler,
    auth: { runtimeClient: runtime, keys: identity.keys, sessionAlive: (sid) => identity.sessionAlive(sid), identity, frontendUrl: ORIGIN },
  });
  ({ id: userId } = await identity.createUser({ email, password: PASSWORD, name: 'Perdió El Teléfono' }));
  await identity.createUser({ email: plain, password: PASSWORD, name: 'Sin Segundo Factor' });
});

afterAll(async () => {
  for (const table of ['session', 'account', 'twoFactor']) {
    await db.$executeRawUnsafe(`DELETE FROM auth."${table}" WHERE "userId" IN (SELECT id FROM auth."user" WHERE email = ANY($1))`, [email, plain]);
  }
  await db.$executeRaw`DELETE FROM auth."user" WHERE email = ANY(${[email, plain]})`;
  await identity.close();
  await db.$disconnect();
  await runtime.$disconnect();
});

const signIn = (agent: ReturnType<typeof request.agent>) =>
  agent.post('/api/auth/sign-in/email').set('Origin', ORIGIN).send({ email, password: PASSWORD });

/** Corre el comando con las respuestas dadas y junta todo lo que escribe. */
async function command(args: string[], answers: string[]) {
  const output: string[] = [];
  const pending = [...answers];
  const code = await runReset(identity, args, {
    ask: async (question) => { output.push(question); return pending.shift() ?? ''; },
    print: (line) => output.push(line),
  });
  return { code, output: output.join('\n') };
}
const args = (of: string) => ['--email', of, '--motivo', 'Perdió el teléfono; confirmado con el OWNER', '--quien', 'Soporte Uno'];
const factor = async () => (await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM auth."twoFactor" WHERE "userId" = ${userId}::uuid`)[0]!.n;

describe('reinicio del segundo factor', () => {
  it('cierra las sesiones, invalida los códigos, queda en la auditoría y no imprime secretos', async () => {
    const agent = request.agent(app);
    await signIn(agent).expect(200);
    const enable = await agent.post('/api/auth/two-factor/enable').set('Origin', ORIGIN).send({ password: PASSWORD }).expect(200);
    const backupCodes = enable.body.backupCodes as string[];
    secrets.push(new URL(enable.body.totpURI).searchParams.get('secret')!, ...backupCodes);
    await db.$executeRaw`UPDATE auth."user" SET "twoFactorEnabled" = true WHERE id = ${userId}::uuid`;
    const stored = await db.$queryRaw<{ secret: string; backupCodes: string; token: string }[]>`
      SELECT t.secret, t."backupCodes", s.token FROM auth."twoFactor" t, auth.session s WHERE t."userId" = ${userId}::uuid AND s."userId" = t."userId"`;
    secrets.push(...stored.flatMap((row) => [row.secret, row.backupCodes, row.token]));

    // Sin confirmar no cambia nada.
    const cancelled = await command(args(email), ['otro@mail.com']);
    expect(cancelled.code).toBe(1);
    expect(cancelled.output).toContain('Perdió El Teléfono');
    expect(await factor()).toBe(1);

    const done = await command(args(email.toUpperCase()), [email]);
    expect(done.code).toBe(0);
    expect(done.output).toMatch(/Sesiones abiertas que se van a cerrar: 1/);
    for (const secret of secrets) expect(cancelled.output + done.output).not.toContain(secret);

    expect(await factor()).toBe(0);
    expect((await agent.get('/api/auth/token').set('Origin', ORIGIN)).status).toBe(401);
    const events = await db.$queryRaw<{ event: string; actor: string; reason: string }[]>`
      SELECT event, actor, reason FROM auth.security_event WHERE user_id = ${userId}::uuid AND event = 'two_factor.reset_by_support'`;
    expect(events).toEqual([{ event: 'two_factor.reset_by_support', actor: 'Soporte Uno', reason: 'Perdió el teléfono; confirmado con el OWNER' }]);

    const mails = await db.$queryRaw<{ subject: string }[]>`
      SELECT subject FROM auth.email_outbox WHERE to_email = ${email} ORDER BY created_at`;
    expect(mails.at(-1)?.subject).toBe('Se reinició el segundo factor de tu cuenta');

    // Entra solo con la contraseña, y un código viejo ya no sirve para nada.
    const again = request.agent(app);
    const res = await signIn(again).expect(200);
    expect(res.body.twoFactorRedirect).toBeUndefined();
    expect((await again.get('/api/auth/token').set('Origin', ORIGIN)).status).toBe(200);
    expect((await again.post('/api/auth/two-factor/verify-backup-code').set('Origin', ORIGIN).send({ code: backupCodes[0] })).status).toBe(400);
  });

  it('pregunta lo que falta y no toca cuentas sin segundo factor ni mails que no existen', async () => {
    const asked = await command([], [plain, 'Perdió el teléfono ayer', 'Soporte Uno']);
    expect(asked.code).toBe(1);
    expect(asked.output).toMatch(/no tiene el segundo factor/);
    expect((await command(args('nadie@test.local'), [])).output).toMatch(/No hay ninguna cuenta/);
    expect((await command(['--email', plain, '--motivo', 'corto', '--quien', 'x'], [])).output).toMatch(/Faltan datos/);
  });

  it('el rol de identidad no puede modificar ni borrar la anotación', async () => {
    await expect(identity.pool.query(`UPDATE auth.security_event SET reason = 'otra'`)).rejects.toThrow(/permission denied/);
  });
});
