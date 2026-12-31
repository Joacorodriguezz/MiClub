import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readAuthEnv } from '../config/auth';
import { withTenant } from '../infrastructure/database/tenant';
import { createIdentity, type Identity } from '../modules/auth/identity';
import { getAccountStatement } from '../modules/finance/ledger.service';
import { adminClient, deleteOrganizations, runtimeClient, TEST_AUTH_SECRET } from '../testing/helpers';
import { assertNotProduction, DEMO_USERS, seedDemo } from './demo';

const PASSWORD = `t-${randomBytes(12).toString('hex')}`;
const db = adminClient();
const runtime = runtimeClient();
let identity: Identity;

const demoOrgIds = async () =>
  (await db.organization.findMany({ where: { slug: { endsWith: '-demo' } }, select: { id: true } })).map((o) => o.id);

const counts = async () => {
  const where = { organizationId: { in: await demoOrgIds() } };
  return {
    organizations: (await demoOrgIds()).length,
    accounts: await db.account.count({ where }),
    people: await db.person.count({ where }),
    charges: await db.charge.count({ where }),
    payments: await db.payment.count({ where }),
    links: await db.personUserLink.count({ where }),
    memberships: await db.organizationMembership.count({ where }),
    authUsers: Number((await identity.pool.query('SELECT count(*) FROM auth."user" WHERE email LIKE $1', ['%@demo.miclub.test'])).rows[0].count),
  };
};

beforeAll(async () => {
  process.env.AUTH_BASE_URL = 'http://127.0.0.1:3100';
  process.env.AUTH_DATABASE_URL ??= 'postgresql://miclub_auth@localhost:55460/miclub_test';
  process.env.BETTER_AUTH_SECRET = TEST_AUTH_SECRET;
  identity = createIdentity({ env: readAuthEnv()! });
});

afterAll(async () => {
  const orgs = await db.organization.findMany({ where: { slug: { endsWith: '-demo' } }, select: { id: true } });
  await deleteOrganizations(db, orgs.map((o) => o.id));
  const emails = Object.values(DEMO_USERS).map((u) => u.email);
  for (const table of ['session', 'account']) {
    await db.$executeRawUnsafe(`DELETE FROM auth."${table}" WHERE "userId" IN (SELECT id FROM auth."user" WHERE email = ANY($1))`, emails);
  }
  await db.$executeRawUnsafe('DELETE FROM auth."user" WHERE email = ANY($1)', emails);
  await db.user.deleteMany({ where: { email: { in: emails } } });
  await identity.close();
  await db.$disconnect();
  await runtime.$disconnect();
});

describe('seed de demostración', () => {
  it('se niega a correr en producción', () => {
    expect(() => assertNotProduction({ NODE_ENV: 'production' })).toThrow(/NODE_ENV=development/);
    // Sin NODE_ENV (o mal escrito) cuenta como producción: la demo tiene cuentas con contraseña conocida.
    expect(() => assertNotProduction({})).toThrow(/NODE_ENV=development/);
    expect(() => assertNotProduction({ NODE_ENV: 'staging' })).toThrow();
    expect(() => assertNotProduction({ NODE_ENV: 'development' })).not.toThrow();
  });

  it('con los clubes y una socia renombrados desde la app, corre dos veces sin duplicar ni pisar nada', async () => {
    const seed = () => seedDemo({ runtime, identity, password: PASSWORD, encryptionKey: Buffer.alloc(32, 7).toString('base64') });
    await seed();
    const before = await counts();
    const ids = await demoOrgIds();
    for (const [i, id] of ids.entries()) {
      await db.organization.update({ where: { id }, data: { name: `Elegido ${i}`, color: '#123456', secondaryColor: '#654321' } });
    }
    const marcela = await db.person.findFirstOrThrow({ where: { organizationId: { in: ids }, firstName: 'Marcela', lastName: 'Ibarra' } });
    await db.person.update({ where: { id: marcela.id }, data: { firstName: 'Marcelina' } });
    await seed();
    await seed();
    expect(await counts()).toEqual(before);
    const clubs = await db.organization.findMany({ where: { id: { in: ids } }, orderBy: { name: 'asc' } });
    expect(clubs.map((c) => [c.name, c.color, c.secondaryColor])).toEqual([['Elegido 0', '#123456', '#654321'], ['Elegido 1', '#123456', '#654321']]);
    await db.person.update({ where: { id: marcela.id }, data: { firstName: 'Marcela' } });
  }, 120_000);

  it('corre dos veces sin duplicar nada, con dos clubes, ~40 socios y deudas de todo tipo', async () => {
    await seedDemo({ runtime, identity, password: PASSWORD, encryptionKey: Buffer.alloc(32, 7).toString('base64') });
    const first = await counts();
    await seedDemo({ runtime, identity, password: PASSWORD, encryptionKey: Buffer.alloc(32, 7).toString('base64') });
    expect(await counts()).toEqual(first);

    expect(first.organizations).toBe(2);
    expect(first.people).toBeGreaterThanOrEqual(40);
    expect(first.authUsers).toBe(Object.keys(DEMO_USERS).length);
    // Hay una familia con dos hijos, y el socio de los dos clubes tiene un vínculo en cada uno.
    const ibarra = await db.person.findMany({ where: { lastName: 'Ibarra', organizationId: { in: await demoOrgIds() } } });
    expect(ibarra).toHaveLength(3);
    const both = await db.user.findUniqueOrThrow({ where: { email: DEMO_USERS.both.email } });
    expect(await db.personUserLink.count({ where: { userId: both.id, revokedAt: null } })).toBe(2);
    // Hay cuentas al día, con deuda vencida y con pago parcial.
    const orgId = ibarra[0]!.organizationId;
    const statuses = new Set<string>();
    const partial = { found: false };
    await withTenant(orgId, async (tx) => {
      for (const account of await tx.account.findMany({ select: { id: true } })) {
        const s = await getAccountStatement(tx, orgId, account.id);
        statuses.add(s.status);
        if (s.charges.some((c) => c.paidCents > 0n && c.outstandingCents > 0n)) partial.found = true;
      }
    }, runtime, { timeoutMs: 60_000 });
    // La familia de la demo debe deuda: una cuota paga, una en parte y una vencida sin pagar.
    const family = await withTenant(orgId, (tx) => getAccountStatement(tx, orgId, ibarra[0]!.accountId), runtime);
    expect(family.totals.debtCents).toBeGreaterThan(0n);
    expect(family.charges.filter((c) => c.status === 'PAID')).toHaveLength(1);
    expect(family.charges.filter((c) => c.status === 'PARTIAL')).toHaveLength(1);
    expect(family.charges.filter((c) => c.status === 'PENDING' && c.overdue).length).toBeGreaterThanOrEqual(1);
    expect(statuses.size).toBeGreaterThanOrEqual(2);
    expect(partial.found).toBe(true);
  }, 120_000);

  it('el tesorero y el cobrador de la demo tienen permisos distintos, y el seed no pisa los que el dueño cambió', async () => {
    const permissionsOf = async (email: string) => (await db.membershipPermission.findMany({
      where: { revokedAt: null, membership: { user: { email } } }, select: { permission: true },
    })).map((p) => p.permission).sort();
    const treasurer = await permissionsOf(DEMO_USERS.adminAlerces.email);
    const collector = await permissionsOf(DEMO_USERS.collectorAlerces.email);
    expect(treasurer).toEqual(expect.arrayContaining(['payments.void', 'billing.issue', 'transfers.reconcile']));
    expect(collector).toEqual(['debtors.notify', 'finance.view', 'members.view', 'payments.record']);
    expect(treasurer).not.toEqual(collector);
    const log = await db.auditLog.count({ where: { entity: 'membership_permissions', action: 'update', organization: { slug: { endsWith: '-demo' } } } });
    expect(log).toBe(2);
    // Un dueño le saca uno; volver a correr el seed no lo devuelve.
    const membership = await db.organizationMembership.findFirstOrThrow({ where: { user: { email: DEMO_USERS.collectorAlerces.email } } });
    await db.membershipPermission.updateMany({ where: { membershipId: membership.id, permission: 'debtors.notify' }, data: { revokedAt: new Date() } });
    await seedDemo({ runtime, identity, password: PASSWORD, encryptionKey: Buffer.alloc(32, 7).toString('base64') });
    expect(await permissionsOf(DEMO_USERS.collectorAlerces.email)).toEqual(['finance.view', 'members.view', 'payments.record']);
  }, 120_000);

  it('las credenciales de demo ingresan', async () => {
    const { api } = identity;
    const signed = await api.signInEmail({ body: { email: DEMO_USERS.family.email, password: PASSWORD } });
    expect(signed.user.email).toBe(DEMO_USERS.family.email);
  });
});
