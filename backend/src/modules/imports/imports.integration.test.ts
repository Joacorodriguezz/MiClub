import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import type { Services } from '../../config/services';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { adminClient, deleteOrganizations, runtimeClient } from '../../testing/helpers';
import { confirmBatch, correctPlan, correctRowDni, createBatch, findBatch, previewBatch } from './imports.service';
import { rulesPlan } from './plan';

/** Correcciones y confirmación contra Postgres real: se confirma exactamente lo que se revisó. */
const db = adminClient();
const runtime = runtimeClient();
const orgs: string[] = [];
const users: string[] = [];

afterAll(async () => {
  await deleteOrganizations(db, orgs);
  await db.user.deleteMany({ where: { id: { in: users } } });
  await Promise.all([db.$disconnect(), runtime.$disconnect()]);
});

const sheet = (name: string, ...rows: string[][]) => ({ name, rows: [['Apellido', 'Nombre', 'DNI'], ...rows] });
const sheets = [
  sheet('Uno', ['Perez', 'Ana', ''], ['Diaz', 'Eva', '28111222']),
  sheet('Dos', ['Gomez', 'Luis', ''], ['Ruiz', 'Juan', '29111222']),
];

async function batch(content = sheets) {
  const org = await db.organization.create({ data: { name: 'Imp', slug: `imp-${randomUUID().slice(0, 12)}` } });
  orgs.push(org.id);
  const user = await db.user.create({ data: { authUserId: randomUUID(), email: `${randomUUID()}@test.local` } });
  users.push(user.id);
  const as = <R>(fn: (tx: TenantTransaction) => Promise<R>) => withTenant(org.id, fn, runtime, { timeoutMs: 60_000 });
  const { id } = await as((tx) => createBatch(tx, { ai: null } as Services, org.id, { fileName: 'p.xlsx', sheets: content }, user.id));
  const preview = () => as(async (tx) => (await previewBatch(tx, org.id, await findBatch(tx, org.id, id))).preview!);
  const onSheet = (index: number) => as((tx) => correctPlan(tx, org.id, id, { ...rulesPlan(content), sheet: index }));
  /** Sin `version`, corrige lo que se ve ahora; con ella, lo que alguien había visto antes. */
  const fix = async (row: number, dni: string, version?: string) => {
    const seen = version ?? (await preview()).version;
    return as((tx) => correctRowDni(tx, org.id, id, row, dni, seen));
  };
  const corrections = async () => (await db.importBatch.findUniqueOrThrow({ where: { id } })).dniCorrections;
  const confirm = (version: string, expectedPeople: number, joinGroups: number[] = []) =>
    as((tx) => confirmBatch(tx, org.id, id, { excludedRows: [], joinGroups, expectedPeople, version }, user.id));
  return { orgId: org.id, preview, onSheet, fix, confirm, corrections };
}

describe('importación: un socio por fila', () => {
  const siblings = [{ name: 'Uno', rows: [
    ['Apellido', 'Nombre', 'DNI', 'Teléfono'],
    ['Perez', 'Ana', '30111222', '2215550101'], ['Perez', 'Juan', '30111223', '2215550101'], ['Diaz', 'Eva', '28111222', '2215550102'],
  ] }];
  const accounts = async (organizationId: string) =>
    (await db.account.findMany({ where: { organizationId }, orderBy: { name: 'asc' }, select: { name: true, _count: { select: { people: true } } } })).map((a) => [a.name, a._count.people]);

  it('cada uno queda con su cuenta aunque se parezcan', async () => {
    const b = await batch(siblings);
    const preview = await b.preview();
    expect(preview.groups.filter((g) => g.rows.length > 1)).toHaveLength(1);
    await b.confirm(preview.version, 3);
    expect(await accounts(b.orgId)).toEqual([['Diaz, Eva', 1], ['Perez, Ana', 1], ['Perez, Juan', 1]]);
  });

  it('comparten cuenta solo si se elige', async () => {
    const b = await batch(siblings);
    const preview = await b.preview();
    await b.confirm(preview.version, 3, [preview.groups.findIndex((g) => g.rows.length > 1)]);
    expect(await accounts(b.orgId)).toEqual([['Diaz, Eva', 1], ['Familia Perez', 2]]);
  });
});

describe('importación: correcciones y versión revisada', () => {
  it('la corrección de una hoja no pasa a la otra, y vuelve al volver', async () => {
    const b = await batch();
    await b.fix(1, '30111222');
    await b.onSheet(1);
    const other = await b.preview();
    expect(other.people.map((p) => p.dni)).toEqual(['29111222']);
    expect(other.pending).toMatchObject([{ row: 1, firstName: 'Luis', rawDni: '' }]);
    await b.onSheet(0);
    expect((await b.preview()).people.map((p) => [p.firstName, p.dni])).toEqual([['Ana', '30111222'], ['Eva', '28111222']]);
  });

  it('una confirmación de una versión anterior se rechaza aunque la cantidad coincida', async () => {
    const b = await batch();
    const seen = await b.preview();
    await b.onSheet(1); // Otra gente, la misma cantidad.
    await expect(b.confirm(seen.version, 1)).rejects.toMatchObject({ status: 409 });
    expect(await db.person.count({ where: { organizationId: b.orgId } })).toBe(0);
    const current = await b.preview();
    await expect(b.confirm(current.version, 1)).resolves.toMatchObject({ people: 1 });
  });

  it('confirmar a la vez que alguien corrige no deja entrar lo que no se revisó', async () => {
    const b = await batch();
    const seen = await b.preview();
    const [confirmed, fixed] = await Promise.allSettled([b.confirm(seen.version, 1), b.fix(1, '30111222', seen.version)]);
    // Gana uno: o se confirmó lo revisado, o la corrección entró antes y la confirmación quedó vieja.
    expect([confirmed.status, fixed.status].filter((s) => s === 'fulfilled')).toHaveLength(1);
    expect(await db.person.count({ where: { organizationId: b.orgId } })).toBe(confirmed.status === 'fulfilled' ? 1 : 0);
  });

  it.each([['guardar', '30999888'], ['borrar', '']])(
    'con dos personas a la vez, %s sobre una hoja que otra ya cambió responde 409 y no toca las correcciones', async (_, dni) => {
      const b = await batch();
      await b.fix(1, '30111222');
      const ana = await b.preview(); // Ana mira la hoja «Uno».
      await b.onSheet(1); // Otra persona pasa a la hoja «Dos»: la fila 1 es de Luis.
      const stored = await b.corrections();
      await expect(b.fix(1, dni, ana.version)).rejects.toMatchObject({ status: 409 });
      expect(await b.corrections()).toEqual(stored);
      expect((await b.preview()).pending).toMatchObject([{ row: 1, firstName: 'Luis', rawDni: '' }]);
    });

  it('dos hojas con las mismas filas no comparten versión', async () => {
    const b = await batch([sheets[0]!, { ...sheets[0]!, name: 'Copia' }]);
    const first = await b.preview();
    await b.onSheet(1);
    expect((await b.preview()).version).not.toBe(first.version);
    await expect(b.fix(1, '30111222', first.version)).rejects.toMatchObject({ status: 409 });
  });
});
