import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminClient, runtimeClient } from '../../testing/helpers';
import { withTenant } from './tenant';

/**
 * Las funciones SECURITY DEFINER corren con los permisos del dueño de las tablas:
 * son la superficie más delicada de la base. Estos tests intentan saltarlas con el
 * rol de runtime (el de la API) y exigen que cada función nueva salga bien configurada.
 */
const db = adminClient();
const runtime = runtimeClient();
const orgA = randomUUID();
const orgB = randomUUID();
const ownerA = randomUUID();
const ownerB = randomUUID();
const adminA = randomUUID();
const emails = { ownerA: `oa-${ownerA}@t.local`, ownerB: `ob-${ownerB}@t.local`, adminA: `aa-${adminA}@t.local` };

async function addMember(caller: string, org: string, email: string, role: string): Promise<boolean> {
  const rows = await runtime.$queryRaw<{ r: boolean }[]>`
    SELECT app_add_member(${caller}::uuid, ${org}::uuid, ${email}, ${role}) AS r`;
  return rows[0]!.r;
}

beforeAll(async () => {
  for (const [id, name] of [[orgA, 'A'], [orgB, 'B']] as const) {
    await db.organization.create({ data: { id, name: `SD ${name}`, slug: `sd-${id.slice(0, 8)}` } });
  }
  const users = await Promise.all(
    [[ownerA, emails.ownerA], [ownerB, emails.ownerB], [adminA, emails.adminA]].map(([authUserId, email]) =>
      db.user.create({ data: { authUserId, email: email! } }),
    ),
  );
  await db.organizationMembership.createMany({
    data: [
      { organizationId: orgA, userId: users[0]!.id, role: 'OWNER' },
      { organizationId: orgB, userId: users[1]!.id, role: 'OWNER' },
      { organizationId: orgA, userId: users[2]!.id, role: 'ADMIN' },
    ],
  });
});

afterAll(async () => {
  await db.$executeRawUnsafe(`DELETE FROM organization_memberships WHERE organization_id = ANY($1::uuid[])`, [orgA, orgB]);
  await db.user.deleteMany({ where: { authUserId: { in: [ownerA, ownerB, adminA] } } });
  await db.organization.deleteMany({ where: { id: { in: [orgA, orgB] } } });
  await Promise.all([db.$disconnect(), runtime.$disconnect()]);
});

describe('app_add_member', () => {
  it('el dueño de otro club no puede sumar gente a este', async () => {
    expect(await addMember(ownerB, orgA, emails.ownerB, 'ADMIN')).toBe(false);
  });

  it('un ADMIN no puede sumar a nadie ni ascenderse a OWNER', async () => {
    expect(await addMember(adminA, orgA, emails.ownerB, 'OWNER')).toBe(false);
    expect(await addMember(adminA, orgA, emails.adminA, 'OWNER')).toBe(false);
    const role = await db.organizationMembership.findFirstOrThrow({ where: { organizationId: orgA, user: { authUserId: adminA } } });
    expect(role.role).toBe('ADMIN');
  });

  it('un usuario inexistente como "dueño" no puede nada', async () => {
    expect(await addMember(randomUUID(), orgA, emails.ownerB, 'ADMIN')).toBe(false);
  });

  it('un rol que no existe se rechaza', async () => {
    await expect(addMember(ownerA, orgA, emails.ownerB, 'SUPERUSER')).rejects.toThrow();
  });
});

describe('rol de runtime', () => {
  it('un ADMIN no puede cambiar roles por SQL directo', async () => {
    await expect(
      withTenant(orgA, (tx) => tx.$executeRaw`UPDATE organization_memberships SET role = 'OWNER' WHERE organization_id = ${orgA}::uuid`, runtime),
    ).rejects.toThrow(/permission denied/);
  });

  it('sin tenant no ve membresías ni personas, y con el tenant A no ve las del club B', async () => {
    const none = await runtime.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM organization_memberships`;
    expect(none[0]!.n).toBe(0);
    const seen = await withTenant(
      orgA,
      (tx) => tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM organization_memberships WHERE organization_id = ${orgB}::uuid`,
      runtime,
    );
    expect(seen[0]!.n).toBe(0);
  });
});

describe('todas las funciones SECURITY DEFINER', () => {
  it('fijan search_path y no se pueden ejecutar como PUBLIC', async () => {
    const rows = await db.$queryRaw<{ proname: string; proconfig: string[] | null; public_exec: boolean; app_exec: boolean }[]>`
      SELECT p.proname, p.proconfig,
             has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
             has_function_privilege('miclub_app', p.oid, 'EXECUTE') AS app_exec
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef`;
    expect(rows.length).toBeGreaterThan(5);
    for (const row of rows) {
      expect(row.proconfig?.some((c) => c.startsWith('search_path=')), `${row.proname} sin search_path fijo`).toBe(true);
      expect(row.public_exec, `${row.proname} ejecutable por PUBLIC`).toBe(false);
      expect(row.app_exec, `${row.proname} no ejecutable por miclub_app`).toBe(true);
    }
  });
});
