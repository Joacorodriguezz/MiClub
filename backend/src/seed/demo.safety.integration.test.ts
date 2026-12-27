import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readAuthEnv } from '../config/auth';
import { assertDemoDatabase, DEMO_DATABASE_MARKER, markDemoDatabase } from '../infrastructure/database/demoGuard';
import { createIdentity, type Identity } from '../modules/auth/identity';
import { adminClient, deleteOrganizations, runtimeClient, TEST_AUTH_SECRET } from '../testing/helpers';
import { DEMO_USERS, seedDemo } from './demo';

const PASSWORD = `t-${randomBytes(12).toString('hex')}`;
const CHANGED = `c-${randomBytes(12).toString('hex')}`;
const OUTSIDER = `alguien-${randomUUID()}@club.test`;
const db = adminClient();
const runtime = runtimeClient();
let identity: Identity;
let realClubId: string | undefined;

const unmark = () => identity.pool.query('DELETE FROM auth."verification" WHERE "identifier" = $1', [DEMO_DATABASE_MARKER]);
const sessionsOf = async (email: string) => Number((await identity.pool.query(
  'SELECT count(*) FROM auth."session" s JOIN auth."user" u ON u."id" = s."userId" WHERE u."email" = $1', [email],
)).rows[0].count);
const signIn = (email: string, password: string) => identity.api.signInEmail({ body: { email, password } });

beforeAll(async () => {
  process.env.AUTH_BASE_URL = 'http://127.0.0.1:3100';
  process.env.AUTH_DATABASE_URL ??= 'postgresql://miclub_auth@localhost:55460/miclub_test';
  process.env.BETTER_AUTH_SECRET = TEST_AUTH_SECRET;
  identity = createIdentity({ env: readAuthEnv()! });
  await unmark();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await unmark();
  const orgs = await db.organization.findMany({
    where: { OR: [{ slug: { endsWith: '-demo' } }, { id: realClubId ?? randomUUID() }] }, select: { id: true },
  });
  await deleteOrganizations(db, orgs.map((o) => o.id));
  const emails = [...Object.values(DEMO_USERS).map((u) => u.email), OUTSIDER];
  for (const table of ['session', 'account']) {
    await db.$executeRawUnsafe(`DELETE FROM auth."${table}" WHERE "userId" IN (SELECT id FROM auth."user" WHERE email = ANY($1))`, emails);
  }
  await db.$executeRawUnsafe('DELETE FROM auth."user" WHERE email = ANY($1)', emails);
  await db.user.deleteMany({ where: { email: { in: emails } } });
  await identity.close();
  await db.$disconnect();
  await runtime.$disconnect();
});

describe('guarda de la base en modo demo', () => {
  it('se niega con un club ajeno y acepta los que se crean después de marcada', async () => {
    const { id } = await identity.createUser({ email: OUTSIDER, password: PASSWORD, name: 'Alguien' });
    const [row] = await runtime.$queryRaw<{ id: string }[]>`
      SELECT app_create_organization(${id}::uuid, ${OUTSIDER}, 'Club de verdad', ${`club-real-${randomUUID()}`}) AS id`;
    realClubId = row!.id;

    await expect(assertDemoDatabase(runtime, identity.pool)).rejects.toThrow(/no son de la demo/);

    // Con el seed en modo demo tampoco se escribe nada: ni cuentas de demo ni el marcador.
    vi.stubEnv('NODE_ENV', 'staging');
    vi.stubEnv('MAIL_TRANSPORT', 'outbox');
    vi.stubEnv('PAYMENTS_PROVIDER', 'fake');
    await expect(seedDemo({ runtime, identity, password: PASSWORD })).rejects.toThrow(/no son de la demo/);
    expect(await identity.findUserIdByEmail(DEMO_USERS.ownerAlerces.email)).toBeNull();
    vi.unstubAllEnvs();

    // Base ya marcada: un club creado durante la demostración no la bloquea.
    await markDemoDatabase(identity.pool);
    await expect(assertDemoDatabase(runtime, identity.pool)).resolves.toBeUndefined();
  }, 60_000);

  it('el seed restablece la contraseña de las cuentas de demo y cierra solo sus sesiones', async () => {
    vi.stubEnv('NODE_ENV', 'staging');
    vi.stubEnv('MAIL_TRANSPORT', 'outbox');
    vi.stubEnv('PAYMENTS_PROVIDER', 'fake');
    const email = DEMO_USERS.ownerAlerces.email;
    await seedDemo({ runtime, identity, password: PASSWORD });

    // Un visitante entra y cambia la contraseña (acá, corriendo el seed con otra).
    await seedDemo({ runtime, identity, password: CHANGED });
    await signIn(email, CHANGED);
    await signIn(OUTSIDER, PASSWORD);
    expect(await sessionsOf(email)).toBe(1);

    await seedDemo({ runtime, identity, password: PASSWORD });

    expect(await sessionsOf(email)).toBe(0);
    expect(await sessionsOf(OUTSIDER)).toBe(1);
    await expect(signIn(email, CHANGED)).rejects.toThrow();
    await expect(signIn(email, PASSWORD)).resolves.toBeTruthy();
    await expect(signIn(OUTSIDER, PASSWORD)).resolves.toBeTruthy();
  }, 240_000);
});
