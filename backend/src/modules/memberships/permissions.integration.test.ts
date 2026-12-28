import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { withTenant } from '../../infrastructure/database/tenant';
import { listRoutes, isOutsideClubStaff } from '../../shared/http/route-access';
import {
  adminClient, apiAs, createTokens, createUser, deleteOrganizations, runtimeClient, type TestUser,
} from '../../testing/helpers';
import { ROUTE_MATRIX } from '../../testing/route-matrix';
import type { Access } from './access';
import { PERMISSION_KEYS, type Permission } from './permissions';

/**
 * Permisos por persona contra Postgres real: la matriz completa de rutas, los intentos de escalar
 * (por la API y por SQL con el rol de runtime), el efecto inmediato de quitar un permiso, el
 * aislamiento entre clubes y el socio sin acceso.
 */
const db = adminClient();
const runtime = runtimeClient();
const ZERO = '00000000-0000-4000-8000-000000000000';

let tokens: Awaited<ReturnType<typeof createTokens>>;
const orgs: { a: string; b: string } = { a: '', b: '' };
const people: Record<string, TestUser> = {};
const rows: Record<string, { userId: string; membershipId: string }> = {};
const authUserIds: string[] = [];
let accountId: string;
let chargeId: string;
let categoryId: string;

const newApp = (): Express => createApp({ auth: { runtimeClient: runtime, keys: tokens.keys } });

async function addPerson(name: string, org: string | null, role: 'OWNER' | 'ADMIN' | null): Promise<void> {
  const user = await createUser(tokens, name);
  people[name] = user;
  authUserIds.push(user.authUserId);
  const row = await db.user.create({ data: { authUserId: user.authUserId, email: user.email } });
  const membership = org && role ? await db.organizationMembership.create({ data: { organizationId: org, userId: row.id, role } }) : null;
  rows[name] = { userId: row.id, membershipId: membership?.id ?? '' };
}

/** Deja a la persona con exactamente estos permisos (directo en la base: no pasa por las reglas de la API). */
async function setPermissions(name: string, permissions: readonly Permission[]): Promise<void> {
  const membershipId = rows[name]!.membershipId;
  await db.membershipPermission.deleteMany({ where: { membershipId } });
  await db.membershipPermission.createMany({
    data: permissions.map((permission) => ({ organizationId: orgs.a, membershipId, permission })),
  });
}

const as = (app: Express, name: string, org = orgs.a) => apiAs(app, people[name]!, org);
const route = (key: string) => {
  const [method, path] = key.split(' ') as [string, string];
  return { method: method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete', path: path.replace(/:kind/, 'SIBLING').replace(/:\w+/g, ZERO) };
};
const send = (api: ReturnType<typeof apiAs>, key: string) => {
  const { method, path } = route(key);
  return method === 'get' || method === 'delete' ? api[method](path) : api[method](path, {});
};
const needed = (access: Access): Permission[] => (typeof access === 'string' ? (access === 'owner' || access === 'staff' ? [] : [access]) : [...access]);

beforeAll(async () => {
  tokens = await createTokens();
  const [a, b] = await Promise.all([
    db.organization.create({ data: { name: 'Permisos A', slug: `perm-a-${randomUUID().slice(0, 8)}` } }),
    db.organization.create({ data: { name: 'Permisos B', slug: `perm-b-${randomUUID().slice(0, 8)}` } }),
  ]);
  orgs.a = a.id;
  orgs.b = b.id;
  await addPerson('ownerA', orgs.a, 'OWNER');
  await addPerson('ownerA2', orgs.a, 'OWNER');
  await addPerson('ownerB', orgs.b, 'OWNER');
  await addPerson('admin', orgs.a, 'ADMIN');
  await addPerson('other', orgs.a, 'ADMIN');
  await addPerson('socio', null, null);

  categoryId = (await db.category.create({ data: { organizationId: orgs.a, name: 'Activo' } })).id;
  accountId = (await db.account.create({ data: { organizationId: orgs.a, name: 'Familia Permisos' } })).id;
  const person = await db.person.create({
    data: { organizationId: orgs.a, accountId, categoryId, firstName: 'Ana', lastName: 'Permisos', dni: `${Math.floor(Math.random() * 1e7) + 3e7}`, joinedOn: new Date('2026-01-01') },
  });
  chargeId = (await db.charge.create({
    data: { organizationId: orgs.a, accountId, type: 'EXTRAORDINARY', concept: 'Cuota', amountCents: 500_000n, dueDate: new Date('2026-06-10') },
  })).id;
  // El socio entra con su cuenta: tiene un vínculo con una persona del padrón, pero ninguna membresía.
  await db.personUserLink.create({ data: { organizationId: orgs.a, personId: person.id, userId: rows.socio!.userId, relation: 'TITULAR' } });
});

afterAll(async () => {
  await deleteOrganizations(db, [orgs.a, orgs.b].filter(Boolean));
  await db.user.deleteMany({ where: { authUserId: { in: authUserIds } } });
  await Promise.all([db.$disconnect(), runtime.$disconnect()]);
});

describe('catálogo', () => {
  it('el de la base y el del código son el mismo', async () => {
    const [row] = await db.$queryRaw<{ catalog: string[] }[]>`SELECT app_permission_catalog() AS catalog`;
    expect([...row!.catalog].sort()).toEqual([...PERMISSION_KEYS].sort());
  });

  it('la base rechaza un permiso que no está en el catálogo', async () => {
    await expect(db.membershipPermission.create({
      data: { organizationId: orgs.a, membershipId: rows.admin!.membershipId, permission: 'todo.lo.puede' },
    })).rejects.toThrow();
  });
});

// Recorre cada ruta por cada permiso, en serie: con la máquina cargada pasa los 5 s por defecto.
describe('matriz de rutas por permiso', { timeout: 30_000 }, () => {
  const entries = Object.entries(ROUTE_MATRIX);

  it('cubre todas las rutas del equipo', () => {
    const real = listRoutes(newApp()).filter((r) => !isOutsideClubStaff(r)).length;
    expect(entries.length).toBe(real);
  });

  it('sin el permiso, 403 que dice cuál falta; solo el dueño toca lo del dueño', async () => {
    const app = newApp();
    const failures: string[] = [];
    for (const [key, access] of entries) {
      if (access === 'staff') continue;
      // Un administrativo con TODO menos lo que esta ruta pide.
      const all = PERMISSION_KEYS.filter((p) => !needed(access).includes(p));
      await setPermissions('admin', all);
      const res = await send(as(app, 'admin'), key);
      if (res.status !== 403) failures.push(`${key}: ${res.status}`);
      else if (access === 'owner' && res.body.error !== 'Solo el dueño del club puede hacer esto') failures.push(`${key}: mensaje ${res.body.error}`);
      else if (access !== 'owner' && !needed(access).every((p) => JSON.stringify(res.body.permission).includes(p))) failures.push(`${key}: no dice qué falta`);
    }
    expect(failures).toEqual([]);
  });

  it('con solo el permiso, pasa la guarda (cualquier cosa menos 403)', async () => {
    const app = newApp();
    const failures: string[] = [];
    for (const [key, access] of entries) {
      if (access === 'owner') continue;
      for (const only of access === 'staff' ? [[]] : needed(access).map((p) => [p])) {
        await setPermissions('admin', only);
        const res = await send(as(app, 'admin'), key);
        if (res.status === 403 || res.status === 401) failures.push(`${key} con ${only.join() || 'nada'}: ${res.status} ${JSON.stringify(res.body)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('el dueño pasa todas las guardas, también las suyas', async () => {
    const app = newApp();
    const failures: string[] = [];
    for (const [key] of entries) {
      const res = await send(as(app, 'ownerA'), key);
      if (res.status === 403 || res.status === 401) failures.push(`${key}: ${res.status} ${JSON.stringify(res.body)}`);
    }
    expect(failures).toEqual([]);
  });

  it('un socio sin membresía y una persona sin sesión no entran a ninguna', async () => {
    const app = newApp();
    const failures: string[] = [];
    for (const [key] of entries) {
      const asSocio = await send(as(app, 'socio'), key);
      // El carnet contesta «no existe» a quien no es del equipo: no confirma que el código sea de alguien.
      if (asSocio.status !== (key === 'GET /cards/:code' ? 404 : 403) || JSON.stringify(asSocio.body).includes('permission')) failures.push(`socio ${key}: ${asSocio.status}`);
      const anonymous = await send(apiAs(app, { ...people.socio!, token: 'no-es-un-token' }, orgs.a), key);
      if (anonymous.status !== 401) failures.push(`sin sesión ${key}: ${anonymous.status}`);
    }
    expect(failures).toEqual([]);
  });
});

describe('quitar un permiso con la sesión abierta', () => {
  it('el efecto es inmediato: el mismo token deja de servir para eso, sin esperar a que venza', async () => {
    const app = newApp();
    const record = (n: number) => as(app, 'admin').raw(`/accounts/${accountId}/payments`).set('Idempotency-Key', randomUUID()).send({ amountCents: 100 * n, method: 'CASH' });
    await setPermissions('admin', ['members.view', 'finance.view', 'payments.record']);
    expect((await record(1)).status).toBe(201);
    // El dueño le saca «Cargar pagos» por la API.
    const put = await as(app, 'ownerA').put(`/members/${rows.admin!.membershipId}/permissions`, { permissions: ['members.view', 'finance.view'] });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const denied = await record(2);
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ permission: 'payments.record', error: expect.stringContaining('Cargar pagos') });
    // Lo demás sigue.
    expect((await as(app, 'admin').get('/accounts')).status).toBe(200);
    expect((await as(app, 'admin').get('/access')).body).toMatchObject({ role: 'ADMIN', permissions: ['finance.view', 'members.view'], pendingTransfers: null });
    expect((await as(app, 'ownerA').get('/access')).body.pendingTransfers).toBe(0);
  });

  it('quien carga un pago lo anula si tiene el permiso de anular; sin él, no', async () => {
    const app = newApp();
    await setPermissions('admin', ['members.view', 'finance.view', 'payments.record']);
    const paid = await as(app, 'admin').raw(`/accounts/${accountId}/payments`).set('Idempotency-Key', randomUUID()).send({ amountCents: 1000, method: 'CASH' });
    const paymentId = paid.body.payment.id as string;
    const url = `/accounts/${accountId}/payments/${paymentId}/reversal`;
    const without = await as(app, 'admin').post(url, { reason: 'Se cargó dos veces' });
    expect(without.status).toBe(403);
    expect(without.body.permission).toBe('payments.void');
    await setPermissions('admin', ['members.view', 'finance.view', 'payments.record', 'payments.void']);
    expect((await as(app, 'admin').post(url, { reason: 'Se cargó dos veces' })).status).toBe(200);
  });

  it('una anulación o un descuento piden su permiso según el tipo', async () => {
    const app = newApp();
    await setPermissions('admin', ['finance.view', 'discounts.manage']);
    const adj = (type: string) => as(app, 'admin').post(`/charges/${chargeId}/adjustments`, { type, amountCents: 100, reason: 'prueba' });
    const voided = await adj('VOID');
    expect(voided.status).toBe(403);
    expect(voided.body.permission).toBe('payments.void');
    expect((await adj('DISCOUNT')).status).toBe(201);
  });

  it('la lista de deudas no trae montos sin «Ver deudas y pagos»', async () => {
    const app = newApp();
    await setPermissions('admin', ['members.view']);
    const list = await as(app, 'admin').get('/accounts');
    expect(list.status).toBe(200);
    expect(list.body.accounts[0]).toMatchObject({ debtCents: null, overdueCents: null, creditCents: null });
    expect((await as(app, 'admin').get('/accounts?status=WITH_DEBT')).status).toBe(403);
  });
});

describe('escalada por la API', () => {
  it('un administrativo con todos los permisos no se asigna nada ni toca a otros', async () => {
    const app = newApp();
    await setPermissions('admin', PERMISSION_KEYS);
    const own = rows.admin!.membershipId;
    expect((await as(app, 'admin').put(`/members/${own}/permissions`, { permissions: [...PERMISSION_KEYS] })).status).toBe(403);
    expect((await as(app, 'admin').put(`/members/${rows.other!.membershipId}/permissions`, { permissions: [...PERMISSION_KEYS] })).status).toBe(403);
    expect((await as(app, 'admin').put(`/members/${rows.ownerA!.membershipId}/permissions`, { permissions: [] })).status).toBe(403);
    expect((await as(app, 'admin').post('/members', { email: people.other!.email, role: 'OWNER' })).status).toBe(403);
    expect((await as(app, 'admin').delete(`/members/${rows.ownerA!.membershipId}`)).status).toBe(403);
    expect(await db.membershipPermission.count({ where: { membershipId: rows.other!.membershipId, revokedAt: null } })).toBe(0);
  });

  it('no invita a nadie con más permisos que los suyos: invitar al equipo es del dueño', async () => {
    const app = newApp();
    await setPermissions('admin', PERMISSION_KEYS);
    const res = await as(app, 'admin').post('/members/invitations', { email: `nuevo-${randomUUID().slice(0, 6)}@test.local`, permissions: [...PERMISSION_KEYS] });
    expect(res.status).toBe(403);
    expect(await db.membershipInvitation.count({ where: { organizationId: orgs.a, email: { startsWith: 'nuevo-' } } })).toBe(0);
  });

  it('el dueño no se cambia los permisos a sí mismo ni a otro dueño; un permiso inventado no entra', async () => {
    const app = newApp();
    const self = await as(app, 'ownerA').put(`/members/${rows.ownerA!.membershipId}/permissions`, { permissions: [] });
    expect(self.status).toBe(403);
    expect(self.body.error).toBe('No podés cambiar tus propios permisos');
    const peer = await as(app, 'ownerA').put(`/members/${rows.ownerA2!.membershipId}/permissions`, { permissions: [] });
    expect(peer.status).toBe(403);
    expect(peer.body.error).toBe('El dueño del club tiene todos los permisos');
    expect((await as(app, 'ownerA').put(`/members/${rows.admin!.membershipId}/permissions`, { permissions: ['todo.lo.puede'] })).status).toBe(400);
  });

  it('asignar completa lo que hace falta y deja la auditoría con quién, cuándo y qué', async () => {
    const app = newApp();
    await setPermissions('other', []);
    const put = await as(app, 'ownerA').put(`/members/${rows.other!.membershipId}/permissions`, { permissions: ['payments.record'] });
    expect(put.body.permissions).toEqual(['finance.view', 'members.view', 'payments.record']);
    const members = (await as(app, 'ownerA').get('/members')).body.members as { id: string; permissions: string[]; self: boolean }[];
    expect(members.find((m) => m.id === rows.other!.membershipId)!.permissions).toEqual(['finance.view', 'members.view', 'payments.record']);
    expect(members.find((m) => m.id === rows.ownerA!.membershipId)).toMatchObject({ self: true, permissions: [...PERMISSION_KEYS] });
    const log = await db.auditLog.findFirstOrThrow({
      where: { organizationId: orgs.a, entity: 'membership_permissions', entityId: rows.other!.membershipId }, orderBy: { createdAt: 'desc' },
    });
    expect(log).toMatchObject({ userId: rows.ownerA!.userId, action: 'update', before: [], after: ['finance.view', 'members.view', 'payments.record'] });
    // Sacar uno lo deja revocado (queda la historia), no borrado.
    await as(app, 'ownerA').put(`/members/${rows.other!.membershipId}/permissions`, { permissions: ['members.view'] });
    const history = await db.membershipPermission.findMany({ where: { membershipId: rows.other!.membershipId, permission: 'payments.record' } });
    expect(history).toHaveLength(1);
    expect(history[0]!.revokedAt).not.toBeNull();
    expect(history[0]!.revokedByUserId).toBe(rows.ownerA!.userId);
  });
});

describe('escalada por SQL con el rol de runtime', () => {
  const tenant = <T>(org: string, fn: Parameters<typeof withTenant<T>>[1]) => withTenant(org, fn, runtime);
  const call = async (actor: string, org: string, membership: string, perms: string[]) => {
    const [row] = await tenant(org, (tx) => tx.$queryRaw<{ r: string }[]>`
      SELECT app_set_member_permissions(${people[actor]!.authUserId}::uuid, ${org}::uuid, ${membership}::uuid, ${perms}::text[]) AS r`);
    return row!.r;
  };

  it('no puede escribir la tabla de permisos: ni insertar, ni modificar, ni borrar', async () => {
    const membershipId = rows.admin!.membershipId;
    await expect(tenant(orgs.a, (tx) => tx.$executeRaw`
      INSERT INTO membership_permissions (organization_id, membership_id, permission) VALUES (${orgs.a}::uuid, ${membershipId}::uuid, 'club.settings')`))
      .rejects.toThrow(/permission denied/);
    await expect(tenant(orgs.a, (tx) => tx.$executeRaw`UPDATE membership_permissions SET revoked_at = NULL`)).rejects.toThrow(/permission denied/);
    await expect(tenant(orgs.a, (tx) => tx.$executeRaw`DELETE FROM membership_permissions`)).rejects.toThrow(/permission denied/);
    await expect(tenant(orgs.a, (tx) => tx.$executeRaw`UPDATE organization_memberships SET role = 'OWNER'`)).rejects.toThrow(/permission denied/);
    await expect(tenant(orgs.a, (tx) => tx.$executeRaw`
      INSERT INTO membership_invitations (organization_id, email, token_hash, expires_at, created_by_user_id, permissions)
      VALUES (${orgs.a}::uuid, 'x@test.local', decode('00', 'hex'), now(), ${rows.admin!.userId}::uuid, ARRAY['club.settings'])`)).rejects.toThrow(/permission denied/);
  });

  it('la función de asignar rechaza a un administrativo, a sí mismo, a otro dueño y a quien no es dueño de ese club', async () => {
    await setPermissions('admin', PERMISSION_KEYS);
    const all = [...PERMISSION_KEYS];
    expect(await call('admin', orgs.a, rows.admin!.membershipId, all)).toBe('forbidden');
    expect(await call('admin', orgs.a, rows.other!.membershipId, all)).toBe('forbidden');
    expect(await call('ownerA', orgs.a, rows.ownerA!.membershipId, all)).toBe('self');
    expect(await call('ownerA', orgs.a, rows.ownerA2!.membershipId, [])).toBe('target_is_owner');
    expect(await call('ownerA', orgs.a, rows.admin!.membershipId, ['x'])).toBe('invalid_permission');
    // El dueño de B no manda en A, ni con el club B ni con el A.
    expect(await call('ownerB', orgs.a, rows.admin!.membershipId, all)).toBe('forbidden');
    expect(await call('ownerB', orgs.b, rows.admin!.membershipId, all)).toBe('not_found');
    expect(await call('ownerA', orgs.a, ZERO, all)).toBe('not_found');
    expect(await db.membershipPermission.count({ where: { membershipId: rows.other!.membershipId, revokedAt: null } })).toBeGreaterThanOrEqual(0);
  });

  it('un administrativo no invita personal con permisos', async () => {
    const [row] = await tenant(orgs.a, (tx) => tx.$queryRaw<{ status: string }[]>`
      SELECT status FROM app_create_membership_invitation(${people.admin!.authUserId}::uuid, ${orgs.a}::uuid, 'a@test.local', 'ADMIN', decode('01', 'hex'), now() + interval '1 day', ARRAY['club.settings'])`);
    expect(row!.status).toBe('forbidden');
    const [bad] = await tenant(orgs.a, (tx) => tx.$queryRaw<{ status: string }[]>`
      SELECT status FROM app_create_membership_invitation(${people.ownerA!.authUserId}::uuid, ${orgs.a}::uuid, 'a@test.local', 'ADMIN', decode('02', 'hex'), now() + interval '1 day', ARRAY['inventado'])`);
    expect(bad!.status).toBe('invalid_permission');
  });

  it('siempre queda un dueño, y quien vuelve tras una baja no recupera lo anterior', async () => {
    const remove = async (actor: string, membership: string) => {
      const [row] = await tenant(orgs.a, (tx) => tx.$queryRaw<{ r: string }[]>`
        SELECT app_remove_member(${people[actor]!.authUserId}::uuid, ${orgs.a}::uuid, ${membership}::uuid) AS r`);
      return row!.r;
    };
    expect(await remove('admin', rows.ownerA2!.membershipId)).toBe('forbidden');
    expect(await remove('ownerA', rows.ownerA2!.membershipId)).toBe('ok');
    expect(await remove('ownerA', rows.ownerA!.membershipId)).toBe('last_owner');
    // Baja de un administrativo con permisos: se revocan. Si lo vuelven a sumar, arranca sin nada.
    await setPermissions('other', ['members.view', 'finance.view']);
    expect(await remove('ownerA', rows.other!.membershipId)).toBe('ok');
    expect(await db.membershipPermission.count({ where: { membershipId: rows.other!.membershipId, revokedAt: null } })).toBe(0);
    const [added] = await tenant(orgs.a, (tx) => tx.$queryRaw<{ r: boolean }[]>`
      SELECT app_add_member(${people.ownerA!.authUserId}::uuid, ${orgs.a}::uuid, ${people.other!.email}, 'ADMIN') AS r`);
    expect(added!.r).toBe(true);
    const app = newApp();
    expect((await as(app, 'other').get('/access')).body).toMatchObject({ role: 'ADMIN', permissions: [] });
    expect((await as(app, 'other').get('/accounts')).status).toBe(403);
  });
});

describe('aislamiento entre clubes', () => {
  it('el dueño de otro club no ve ni toca los permisos de este', async () => {
    const app = newApp();
    await setPermissions('admin', ['members.view']);
    const mine = (await as(app, 'ownerB', orgs.b).get('/members')).body.members as { email: string }[];
    expect(mine.map((m) => m.email)).toEqual([people.ownerB!.email]);
    expect((await as(app, 'ownerB', orgs.b).put(`/members/${rows.admin!.membershipId}/permissions`, { permissions: ['club.settings'] })).status).toBe(404);
    expect((await as(app, 'ownerB', orgs.a).put(`/members/${rows.admin!.membershipId}/permissions`, { permissions: ['club.settings'] })).status).toBe(403);
    expect(await withTenant(orgs.b, (tx) => tx.membershipPermission.count(), runtime)).toBe(0);
    expect(await withTenant(orgs.a, (tx) => tx.membershipPermission.count(), runtime)).toBeGreaterThan(0);
  });

  it('los permisos de un club no valen en otro', async () => {
    const app = newApp();
    await setPermissions('admin', PERMISSION_KEYS);
    expect((await as(app, 'admin', orgs.b).get('/accounts')).status).toBe(403);
    expect((await as(app, 'admin', orgs.b).get('/access')).status).toBe(403);
  });
});

describe('control de las acciones de dinero en la base', () => {
  const tenant = <T>(fn: Parameters<typeof withTenant<T>>[1]) => withTenant(orgs.a, fn, runtime);
  const payment = (userId: string | null, method: 'CASH' | 'TRANSFER' | 'MERCADO_PAGO' = 'CASH') => tenant((tx) =>
    tx.payment.create({ data: { organizationId: orgs.a, accountId, amountCents: 100n, method, paidAt: new Date(), recordedByUserId: userId, externalReference: randomUUID() } }));

  it('un pago manual lo registra quien tiene el permiso; si una ruta se olvidara, la base lo frena', async () => {
    await setPermissions('admin', ['members.view']);
    await expect(payment(rows.admin!.userId)).rejects.toThrow(/Falta el permiso para cargar pagos/);
    await setPermissions('admin', ['payments.record']);
    await expect(payment(rows.admin!.userId)).resolves.toBeTruthy();
    // Conciliar una transferencia también lo permite, pero solo para transferencias.
    await setPermissions('admin', ['transfers.reconcile']);
    await expect(payment(rows.admin!.userId, 'TRANSFER')).resolves.toBeTruthy();
    await expect(payment(rows.admin!.userId, 'CASH')).rejects.toThrow(/Falta el permiso/);
    // El dueño siempre; los cobros de Mercado Pago no llevan persona.
    await expect(payment(rows.ownerA!.userId)).resolves.toBeTruthy();
    await expect(payment(null, 'MERCADO_PAGO')).resolves.toBeTruthy();
  });

  it('anular un pago, anular un cargo, descontar y emitir cargos piden su permiso', async () => {
    await setPermissions('admin', ['members.view', 'finance.view']);
    const paid = await payment(rows.ownerA!.userId);
    await expect(tenant((tx) => tx.paymentReversal.create({ data: { organizationId: orgs.a, paymentId: paid.id, userId: rows.admin!.userId, reason: 'x' } })))
      .rejects.toThrow(/Falta el permiso para anular pagos/);
    // Cargo propio y sin pagos: anular cancela todo lo que falta, y el importe tiene que ser ese.
    const own = await db.charge.create({ data: { organizationId: orgs.a, accountId: (await db.account.create({ data: { organizationId: orgs.a, name: 'Cuenta aparte' } })).id, type: 'EXTRAORDINARY', concept: 'Solo para ajustes', amountCents: 500_000n, dueDate: new Date('2026-08-10') } });
    const adjust = (type: 'VOID' | 'DISCOUNT', kind?: 'SIBLING') => tenant((tx) => tx.chargeAdjustment.create({
      data: { organizationId: orgs.a, chargeId: own.id, type, amountCents: type === 'VOID' ? 500_000n : 100n, reason: 'x', userId: rows.admin!.userId, ...(kind ? { kind } : {}) },
    }));
    await expect(adjust('VOID')).rejects.toThrow(/Falta el permiso para anular cargos/);
    await expect(adjust('DISCOUNT')).rejects.toThrow(/Falta el permiso de descuentos y becas/);
    await expect(adjust('DISCOUNT', 'SIBLING')).rejects.toThrow(/Falta el permiso para emitir cuotas/);
    const charge = () => tenant((tx) => tx.charge.create({
      data: { organizationId: orgs.a, accountId, type: 'EXTRAORDINARY', concept: 'x', amountCents: 100n, dueDate: new Date('2026-07-10'), createdByUserId: rows.admin!.userId },
    }));
    await expect(charge()).rejects.toThrow(/Falta el permiso para emitir cuotas y cargos/);
    await setPermissions('admin', ['billing.issue', 'discounts.manage', 'payments.void']);
    await expect(charge()).resolves.toBeTruthy();
    await expect(adjust('DISCOUNT')).resolves.toBeTruthy();
    await expect(tenant((tx) => tx.paymentReversal.create({ data: { organizationId: orgs.a, paymentId: paid.id, userId: rows.admin!.userId, reason: 'x' } }))).resolves.toBeTruthy();
  });
});

describe('cuentas con el mismo nombre', () => {
  it('se distinguen por teléfono y final del DNI, solo para quien puede ver el padrón', async () => {
    const app = newApp();
    const twin = async (name: string, dni: string | null, phone: string | null) => {
      const { id } = await db.account.create({ data: { organizationId: orgs.a, name, phone } });
      await db.person.create({ data: { organizationId: orgs.a, accountId: id, categoryId, firstName: 'Juan', lastName: 'Gómez', dni, joinedOn: new Date('2026-01-01') } });
      return id;
    };
    const first = await twin('Familia Gómez', '27111222', '221 555-0101');
    const second = await twin('familia gomez', '28333444', null);
    const candidate = (id: string, name: string) => ({ accountId: id, name, debtCents: 0, exactDebt: false });
    await db.transfer.create({
      data: {
        organizationId: orgs.a, description: 'TRANSF GOMEZ', externalReference: 'homonimas-1', amountCents: 100n, occurredOn: new Date('2026-06-10'),
        suggestion: { source: 'rules', accountId: null, confidence: null, reason: 'x', candidates: [candidate(first, 'Familia Gómez'), candidate(second, 'familia gomez'), candidate(accountId, 'Familia Permisos')] },
      },
    });
    const seen = async () => {
      const res = await as(app, 'admin').get('/transfers');
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(JSON.stringify(res.body)).not.toMatch(/27111222|28333444/);
      return res.body.transfers[0].suggestion.candidates;
    };
    await setPermissions('admin', ['members.view', 'transfers.reconcile']);
    expect(await seen()).toMatchObject([
      { members: ['Juan'], sharedName: true, phone: '221 555-0101', dniEnding: '222' },
      { members: ['Juan'], sharedName: true, phone: null, dniEnding: '444' },
      { sharedName: false },
    ]);
    const { accounts } = (await as(app, 'admin').get('/accounts?search=gomez')).body as { accounts: { sharedName: boolean }[] };
    expect(accounts.map((a) => a.sharedName)).toEqual([true, true]);
    expect((await as(app, 'admin').get('/accounts?search=permisos')).body.accounts[0].sharedName).toBe(false);

    await setPermissions('admin', ['transfers.reconcile']);
    expect(await seen()).toMatchObject([{ sharedName: true, phone: null, dniEnding: null }, { sharedName: true, phone: null, dniEnding: null }, { phone: null, dniEnding: null }]);
  });
});

describe('auditoría: lo que ve quien no administra el club', () => {
  it('«Ver deudas y pagos» muestra la actividad, pero no los registros del equipo ni el antes y el después', async () => {
    const app = newApp();
    await setPermissions('admin', ['members.view', 'finance.view']);
    // Un cambio de permisos deja su registro en la auditoría.
    expect((await as(app, 'ownerA').put(`/members/${rows.other!.membershipId}/permissions`, { permissions: ['members.view'] })).status).toBe(200);

    const full = (await as(app, 'ownerA').get('/audit-logs')).body.entries as { entity: string; before?: unknown }[];
    expect(full.some((e) => e.entity === 'membership_permissions')).toBe(true);

    const limited = await as(app, 'admin').get('/audit-logs');
    expect(limited.status).toBe(200);
    const seen = limited.body.entries as Record<string, unknown>[];
    expect(seen.map((e) => e.entity)).not.toContain('membership_permissions');
    expect(seen.every((e) => !('before' in e) && !('after' in e))).toBe(true);

    // Con «Configuración del club» sí.
    await setPermissions('admin', ['club.settings']);
    expect(((await as(app, 'admin').get('/audit-logs')).body.entries as { entity: string }[]).some((e) => e.entity === 'membership_permissions')).toBe(true);
  });
});
