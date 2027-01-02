import { randomUUID } from 'node:crypto';
import { createPrismaClient } from './prismaClient';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type TenantTransaction as Tx, withTenant } from './tenant';

/**
 * Test de aislamiento multi-tenant contra un Postgres real con las migraciones
 * aplicadas. Es bloqueante en CI: si falla, un club puede ver datos de otro.
 *
 * Usa dos conexiones, como en producción:
 * - `DATABASE_URL`: el rol que corre las migraciones. Acá solo siembra y limpia.
 * - `RUNTIME_DATABASE_URL`: el rol con el que se conecta la API, LOGIN y sin
 *   SUPERUSER ni BYPASSRLS, miembro de `miclub_app`. Todas las aserciones pasan
 *   por esta conexión.
 *
 * `connection_limit=1` en la conexión de runtime fuerza a que todas sus queries
 * usen la misma conexión, para probar que el contexto de tenant no sobrevive a
 * la transacción.
 */
function requiredUrl(name: string): URL {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Falta ${name} para el test de aislamiento`);
  }
  return new URL(value);
}

const runtimeUrl = requiredUrl('RUNTIME_DATABASE_URL');
runtimeUrl.searchParams.set('connection_limit', '1');

const admin = createPrismaClient(requiredUrl('DATABASE_URL').toString());
const app = createPrismaClient(runtimeUrl.toString(), { maxConnections: 1 });

const suffix = randomUUID().slice(0, 8);
let orgA: string;
let orgB: string;
let userA: string;
let userB: string;
let membershipA: string;

// Registros de dinero del club A y del club B, sembrados con el rol de migraciones.
const accountA = randomUUID();
const accountB = randomUUID();
let periodA: string;
let periodB: string;
let chargeA: string;
let chargeB: string;
let paymentA: string;
let paymentB: string;
let allocationA: string;
let allocationB: string;

beforeAll(async () => {
  const [a, b] = await Promise.all([
    admin.organization.create({ data: { name: 'Club A', slug: `club-a-${suffix}` } }),
    admin.organization.create({ data: { name: 'Club B', slug: `club-b-${suffix}` } }),
  ]);
  orgA = a.id;
  orgB = b.id;

  const [ua, ub] = await Promise.all([
    admin.user.create({ data: { authUserId: randomUUID(), email: `a-${suffix}@test.local` } }),
    admin.user.create({ data: { authUserId: randomUUID(), email: `b-${suffix}@test.local` } }),
  ]);
  userA = ua.id;
  userB = ub.id;

  const [ma] = await Promise.all([
    admin.organizationMembership.create({
      data: { organizationId: orgA, userId: userA, role: 'OWNER' },
    }),
    admin.organizationMembership.create({
      data: { organizationId: orgB, userId: userB, role: 'OWNER' },
    }),
  ]);
  membershipA = ma.id;

  const periods = await Promise.all([
    admin.billingPeriod.create({
      data: { organizationId: orgA, year: 2099, month: 1, dueDate: new Date('2099-01-10') },
    }),
    admin.billingPeriod.create({
      data: { organizationId: orgB, year: 2099, month: 1, dueDate: new Date('2099-01-10') },
    }),
  ]);
  periodA = periods[0].id;
  periodB = periods[1].id;

  // Los cargos y pagos cuelgan de una cuenta (FK compuesta con el club).
  await Promise.all([
    admin.account.create({ data: { id: accountA, organizationId: orgA, name: 'Cuenta A' } }),
    admin.account.create({ data: { id: accountB, organizationId: orgB, name: 'Cuenta B' } }),
  ]);

  const charges = await Promise.all([
    admin.charge.create({
      data: {
        organizationId: orgA, accountId: accountA, billingPeriodId: periodA, type: 'FEE',
        concept: 'Cuota A', amountCents: 10000n, dueDate: new Date('2099-01-10'),
      },
    }),
    admin.charge.create({
      data: {
        organizationId: orgB, accountId: accountB, billingPeriodId: periodB, type: 'FEE',
        concept: 'Cuota B', amountCents: 10000n, dueDate: new Date('2099-01-10'),
      },
    }),
  ]);
  chargeA = charges[0].id;
  chargeB = charges[1].id;

  const payments = await Promise.all([
    admin.payment.create({
      data: { organizationId: orgA, accountId: accountA, amountCents: 5000n, method: 'CASH', paidAt: new Date() },
    }),
    admin.payment.create({
      data: { organizationId: orgB, accountId: accountB, amountCents: 5000n, method: 'CASH', paidAt: new Date() },
    }),
  ]);
  paymentA = payments[0].id;
  paymentB = payments[1].id;

  const allocations = await Promise.all([
    admin.paymentAllocation.create({
      data: { organizationId: orgA, paymentId: paymentA, chargeId: chargeA, amountCents: 5000n },
    }),
    admin.paymentAllocation.create({
      data: { organizationId: orgB, paymentId: paymentB, chargeId: chargeB, amountCents: 5000n },
    }),
  ]);
  allocationA = allocations[0].id;
  allocationB = allocations[1].id;
});

afterAll(async () => {
  // Limpieza con el rol de migraciones; el rol de runtime no puede borrar.
  // Los registros de dinero no se borran ni siquiera como dueño: los triggers del
  // ledger lo impiden, así que la limpieza desactiva los triggers en su transacción.
  const orgs = [orgA, orgB];
  await admin.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
    await tx.paymentAllocation.deleteMany({ where: { organizationId: { in: orgs } } });
    await tx.payment.deleteMany({ where: { organizationId: { in: orgs } } });
    await tx.charge.deleteMany({ where: { organizationId: { in: orgs } } });
    await tx.billingPeriod.deleteMany({ where: { organizationId: { in: orgs } } });
    await tx.collectionRules.deleteMany({ where: { organizationId: { in: orgs } } });
    await tx.account.deleteMany({ where: { organizationId: { in: orgs } } });
    await tx.organizationMembership.deleteMany({ where: { organizationId: { in: orgs } } });
    await tx.user.deleteMany({ where: { id: { in: [userA, userB] } } });
    await tx.organization.deleteMany({ where: { id: { in: orgs } } });
  });
  await Promise.all([admin.$disconnect(), app.$disconnect()]);
});

describe('aislamiento multi-tenant (RLS)', () => {
  it('la API se conecta con un rol sin SUPERUSER ni BYPASSRLS', async () => {
    const [role] = await app.$queryRaw<{ rolsuper: boolean; rolbypassrls: boolean }[]>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `;

    expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it('sin withTenant, el rol de runtime no ve ninguna fila (falla cerrado)', async () => {
    const [orgs, memberships] = await Promise.all([
      app.organization.findMany({ where: { id: { in: [orgA, orgB] } } }),
      app.organizationMembership.findMany({ where: { organizationId: { in: [orgA, orgB] } } }),
    ]);

    expect(orgs).toEqual([]);
    expect(memberships).toEqual([]);
  });

  it('un club solo ve su propia organización', async () => {
    const orgs = await withTenant(orgA, (tx) => tx.organization.findMany(), app);

    expect(orgs.map((o) => o.id)).toEqual([orgA]);
  });

  it('con el contexto del club A, las membresías del club B devuelven cero filas', async () => {
    const rows = await withTenant(
      orgA,
      (tx) => tx.organizationMembership.findMany({ where: { organizationId: orgB } }),
      app,
    );

    expect(rows).toEqual([]);
  });

  it('un club solo ve a los usuarios que son miembros suyos', async () => {
    const users = await withTenant(
      orgA,
      (tx) => tx.user.findMany({ where: { id: { in: [userA, userB] } } }),
      app,
    );

    expect(users.map((u) => u.id)).toEqual([userA]);
  });

  it('el club A no puede crear una membresía en el club B', async () => {
    await expect(
      withTenant(
        orgA,
        (tx) =>
          tx.organizationMembership.create({
            data: { organizationId: orgB, userId: userA, role: 'ADMIN' },
          }),
        app,
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('el club A no puede sumarse a un usuario ajeno para ver su email', async () => {
    await expect(
      withTenant(
        orgA,
        (tx) =>
          tx.organizationMembership.create({
            data: { organizationId: orgA, userId: userB, role: 'ADMIN' },
          }),
        app,
      ),
    ).rejects.toThrow(/permission denied/);

    const visible = await withTenant(
      orgA,
      (tx) => tx.user.findMany({ where: { id: userB } }),
      app,
    );
    expect(visible).toEqual([]);
  });

  it('el club A no puede reasignar su membresía a un usuario ajeno', async () => {
    await expect(
      withTenant(
        orgA,
        (tx) =>
          tx.organizationMembership.update({ where: { id: membershipA }, data: { userId: userB } }),
        app,
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('el club A no puede cambiar el rol de sus membresías (escalada cerrada)', async () => {
    await expect(
      withTenant(
        orgA,
        (tx) =>
          tx.organizationMembership.update({ where: { id: membershipA }, data: { role: 'ADMIN' } }),
        app,
      ),
    ).rejects.toThrow(/permission denied/);

    const row = await admin.organizationMembership.findUniqueOrThrow({ where: { id: membershipA } });
    expect(row.role).toBe('OWNER');
  });

  it('un ADMIN no puede autoascenderse a OWNER', async () => {
    await admin.organizationMembership.update({ where: { id: membershipA }, data: { role: 'ADMIN' } });
    try {
      await expect(
        withTenant(
          orgA,
          (tx) =>
            tx.organizationMembership.update({ where: { id: membershipA }, data: { role: 'OWNER' } }),
          app,
        ),
      ).rejects.toThrow(/permission denied/);
    } finally {
      await admin.organizationMembership.update({ where: { id: membershipA }, data: { role: 'OWNER' } });
    }
  });

  it('el club A no puede modificar la organización del club B', async () => {
    const result = await withTenant(
      orgA,
      (tx) => tx.organization.updateMany({ where: { id: orgB }, data: { name: 'Hackeado' } }),
      app,
    );

    expect(result.count).toBe(0);
    const orgBNow = await admin.organization.findUniqueOrThrow({ where: { id: orgB } });
    expect(orgBNow.name).toBe('Club B');
  });

  it('el rol de runtime no puede borrar: las bajas son lógicas', async () => {
    await expect(
      withTenant(
        orgA,
        (tx) => tx.organizationMembership.deleteMany({ where: { organizationId: orgA } }),
        app,
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('el tenant y el rol no sobreviven a la transacción (seguro con pooling)', async () => {
    await withTenant(orgA, (tx) => tx.organization.findMany(), app);

    const [after] = await app.$queryRaw<{ tenant: string | null; role: string }[]>`
      SELECT NULLIF(current_setting('app.organization_id', true), '') AS tenant,
             current_user::text AS role
    `;

    expect(after.tenant).toBeNull();
    expect(after.role).not.toBe('miclub_app');
  });

  it('rechaza un organizationId que no es UUID', async () => {
    await expect(withTenant('club-a', (tx) => tx.organization.findMany(), app)).rejects.toThrow(
      /UUID/,
    );
  });
});

describe('aislamiento multi-tenant de los registros de dinero (RLS)', () => {
  it('el club A ve sus propias filas de cada tabla de dinero (el contexto funciona)', async () => {
    const [periods, charges, payments, allocations] = await withTenant(orgA, (tx) =>
      Promise.all([
        tx.billingPeriod.findMany({ where: { organizationId: orgA } }),
        tx.charge.findMany({ where: { organizationId: orgA } }),
        tx.payment.findMany({ where: { organizationId: orgA } }),
        tx.paymentAllocation.findMany({ where: { organizationId: orgA } }),
      ]),
      app,
    );

    expect(periods.map((r) => r.id)).toContain(periodA);
    expect(charges.map((r) => r.id)).toContain(chargeA);
    expect(payments.map((r) => r.id)).toContain(paymentA);
    expect(allocations.map((r) => r.id)).toContain(allocationA);
  });

  it('con el contexto del club A, no se ve ninguna fila del club B en billing_periods, charges, payments ni payment_allocations', async () => {
    const [periods, charges, payments, allocations] = await withTenant(orgA, (tx) =>
      Promise.all([
        tx.billingPeriod.findMany({ where: { id: periodB } }),
        tx.charge.findMany({ where: { id: chargeB } }),
        tx.payment.findMany({ where: { id: paymentB } }),
        tx.paymentAllocation.findMany({ where: { id: allocationB } }),
      ]),
      app,
    );

    expect(periods).toEqual([]);
    expect(charges).toEqual([]);
    expect(payments).toEqual([]);
    expect(allocations).toEqual([]);
  });

  it('un findMany sin filtro por club, con el contexto del club A, no devuelve filas del club B', async () => {
    const [periods, charges, payments, allocations] = await withTenant(orgA, (tx) =>
      Promise.all([
        tx.billingPeriod.findMany(),
        tx.charge.findMany(),
        tx.payment.findMany(),
        tx.paymentAllocation.findMany(),
      ]),
      app,
    );

    const everyone = [...periods, ...charges, ...payments, ...allocations];
    expect(everyone.filter((r) => r.organizationId === orgB)).toEqual([]);
  });

  it('con el contexto del club A, actualizar filas del club B no modifica nada', async () => {
    // billing_periods tiene UPDATE concedido: RLS filtra la fila y no matchea nada.
    const periodResult = await withTenant(
      orgA,
      (tx) => tx.billingPeriod.updateMany({ where: { id: periodB }, data: { status: 'CLOSED' } }),
      app,
    );
    expect(periodResult.count).toBe(0);

    // charges, payments y payment_allocations no tienen UPDATE concedido al rol
    // de runtime: la base rechaza la sentencia antes de llegar a RLS.
    await expect(
      withTenant(orgA, (tx) => tx.charge.updateMany({ where: { id: chargeB }, data: { concept: 'x' } }), app),
    ).rejects.toThrow(/permission denied/);
    await expect(
      withTenant(orgA, (tx) => tx.payment.updateMany({ where: { id: paymentB }, data: { notes: 'x' } }), app),
    ).rejects.toThrow(/permission denied/);
    await expect(
      withTenant(
        orgA,
        (tx) => tx.paymentAllocation.updateMany({ where: { id: allocationB }, data: { amountCents: 1n } }),
        app,
      ),
    ).rejects.toThrow(/permission denied/);

    // Verificación con el rol de migraciones: nada cambió.
    const [period, charge, payment] = await Promise.all([
      admin.billingPeriod.findUniqueOrThrow({ where: { id: periodB } }),
      admin.charge.findUniqueOrThrow({ where: { id: chargeB } }),
      admin.payment.findUniqueOrThrow({ where: { id: paymentB } }),
    ]);
    expect(period.status).toBe('OPEN');
    expect(charge.concept).toBe('Cuota B');
    expect(payment.notes).toBeNull();
  });

  it('el club A no puede borrar filas de dinero (ni propias ni ajenas): no hay DELETE concedido', async () => {
    const where = { where: { organizationId: { in: [orgA, orgB] } } };
    await expect(withTenant(orgA, (tx) => tx.billingPeriod.deleteMany(where), app)).rejects.toThrow(/permission denied/);
    await expect(withTenant(orgA, (tx) => tx.charge.deleteMany(where), app)).rejects.toThrow(/permission denied/);
    await expect(withTenant(orgA, (tx) => tx.payment.deleteMany(where), app)).rejects.toThrow(/permission denied/);
    await expect(withTenant(orgA, (tx) => tx.paymentAllocation.deleteMany(where), app)).rejects.toThrow(/permission denied/);
  });

  it('el club A no puede insertar filas en el club B (WITH CHECK de RLS)', async () => {
    await expect(
      withTenant(
        orgA,
        (tx) =>
          tx.charge.create({
            data: {
              organizationId: orgB, accountId: accountA, billingPeriodId: periodB, type: 'FEE',
              concept: 'Inyectada', amountCents: 100n, dueDate: new Date('2099-01-10'),
            },
          }),
        app,
      ),
    ).rejects.toThrow(/row-level security/);

    await expect(
      withTenant(
        orgA,
        (tx) =>
          tx.payment.create({
            data: { organizationId: orgB, accountId: accountA, amountCents: 100n, method: 'CASH', paidAt: new Date() },
          }),
        app,
      ),
    ).rejects.toThrow(/row-level security/);

    await expect(
      withTenant(
        orgA,
        (tx) =>
          tx.billingPeriod.create({
            data: { organizationId: orgB, year: 2098, month: 2, dueDate: new Date('2098-02-10') },
          }),
        app,
      ),
    ).rejects.toThrow(/row-level security/);

    await expect(
      withTenant(
        orgA,
        (tx) =>
          tx.paymentAllocation.create({
            data: { organizationId: orgB, paymentId: paymentB, chargeId: chargeB, amountCents: 1n },
          }),
        app,
      ),
      // El trigger del ledger valida el pago primero: como es ajeno, no es visible.
    ).rejects.toThrow(/row-level security|inexistente/);
  });

  it('el club A no puede aplicar un pago propio a un cargo del club B', async () => {
    // Pago y cargo de distintos clubes: la FK compuesta o la política lo rechazan.
    await expect(
      withTenant(
        orgA,
        (tx) =>
          tx.paymentAllocation.create({
            data: { organizationId: orgA, paymentId: paymentA, chargeId: chargeB, amountCents: 1n },
          }),
        app,
      ),
    ).rejects.toThrow();
  });
});

describe('aislamiento de los datos para transferir (RLS)', () => {
  const detailsOf = (organizationId: string, updatedByUserId: string, alias: string) => ({ organizationId, updatedByUserId, alias, holder: 'Titular' });
  beforeAll(async () => {
    await admin.transferDetails.createMany({ data: [detailsOf(orgA, userA, 'club.a.alias'), detailsOf(orgB, userB, 'club.b.alias')] });
  });
  afterAll(async () => {
    await admin.transferDetails.deleteMany({ where: { organizationId: { in: [orgA, orgB] } } });
  });

  it('cada club ve solo los suyos, y sin club no se ve ninguno', async () => {
    const seen = await withTenant(orgA, (tx) => tx.transferDetails.findMany({ select: { alias: true } }), app);
    expect(seen).toEqual([{ alias: 'club.a.alias' }]);
    // Falla cerrado: sin rol de club no hay permiso, o no hay filas.
    const loose = await app.transferDetails.findMany().catch(() => []);
    expect(loose).toEqual([]);
  });

  it('un club no cambia, no crea ni borra los de otro', async () => {
    const { count } = await withTenant(orgA, (tx) => tx.transferDetails.updateMany({ where: { organizationId: orgB }, data: { alias: 'robado.alias' } }), app);
    expect(count).toBe(0);
    await expect(withTenant(orgA, (tx) => tx.transferDetails.update({ where: { organizationId: orgA }, data: { organizationId: orgB } }), app)).rejects.toThrow();
    await admin.transferDetails.delete({ where: { organizationId: orgB } });
    await expect(withTenant(orgA, (tx) => tx.transferDetails.create({ data: detailsOf(orgB, userA, 'robado.alias') }), app)).rejects.toThrow(/row-level security/);
    await expect(withTenant(orgA, (tx) => tx.transferDetails.deleteMany(), app)).rejects.toThrow(/permission denied/);
  });
});

describe('aislamiento multi-tenant de las reglas de cobro (RLS)', () => {
  beforeAll(async () => {
    await admin.collectionRules.createMany({
      data: [
        { organizationId: orgA, updatedByUserId: userA, joinProration: 'PRORATED' },
        { organizationId: orgB, updatedByUserId: userB, joinProration: 'NEXT_MONTH' },
      ],
    });
  });

  it('cada club ve solo sus reglas y sin contexto no se ve ninguna', async () => {
    const rows = await withTenant(orgA, (tx) => tx.collectionRules.findMany(), app);
    expect(rows.map((r) => r.organizationId)).toEqual([orgA]);
    expect(await app.collectionRules.findMany({ where: { organizationId: { in: [orgA, orgB] } } })).toEqual([]);
  });

  it('el club A no puede cambiar ni crear las del club B', async () => {
    const changed = await withTenant(orgA, (tx) =>
      tx.collectionRules.updateMany({ where: { organizationId: orgB }, data: { joinProration: 'FULL_MONTH' } }), app);
    expect(changed.count).toBe(0);
    await expect(withTenant(orgA, (tx) =>
      tx.collectionRules.create({ data: { organizationId: orgB, updatedByUserId: userA } }), app)).rejects.toThrow();
  });

  it('un recargo del club A no puede salir de una cuota del club B', async () => {
    await expect(withTenant(orgA, (tx) =>
      tx.charge.create({
        data: {
          organizationId: orgA, accountId: accountA, type: 'LATE_FEE', concept: 'Ajeno', amountCents: 1n,
          dueDate: new Date('2099-02-01'), sourceChargeId: chargeB,
        },
      }), app)).rejects.toThrow();
  });
});

describe('aislamiento de los partidos (RLS)', () => {
  const matchOf = (organizationId: string, leagueId: string, createdByUserId: string) =>
    ({ organizationId, leagueId, createdByUserId, playedOn: new Date('2026-05-02'), opponent: 'Rival', venue: 'HOME' as const });
  const made: Record<string, { leagueId: string; matchId: string; personId: string }> = {};
  beforeAll(async () => {
    for (const [organizationId, userId, accountId] of [[orgA, userA, accountA], [orgB, userB, accountB]] as const) {
      const discipline = await admin.discipline.create({ data: { organizationId, name: 'Futsal' } });
      const league = await admin.league.create({ data: { organizationId, disciplineId: discipline.id, name: 'Interna' } });
      const category = await admin.category.create({ data: { organizationId, name: 'Jugador' } });
      const person = await admin.person.create({ data: { organizationId, accountId, categoryId: category.id, firstName: 'Leo', lastName: 'Juega', joinedOn: new Date('2026-01-01') } });
      const reserve = await admin.person.create({ data: { organizationId, accountId, categoryId: category.id, firstName: 'Teo', lastName: 'Entra', joinedOn: new Date('2026-01-01') } });
      const match = await admin.match.create({ data: matchOf(organizationId, league.id, userId) });
      await admin.matchPlayer.createMany({ data: [person, reserve].map((p, i) => ({ organizationId, matchId: match.id, personId: p.id, starter: i === 0 })) });
      await admin.matchSubstitution.create({ data: { organizationId, matchId: match.id, position: 0, minute: 10, outPersonId: person.id, inPersonId: reserve.id } });
      made[organizationId] = { leagueId: league.id, matchId: match.id, personId: person.id };
    }
  });
  afterAll(async () => {
    const organizationId = { in: [orgA, orgB] };
    await admin.matchSubstitution.deleteMany({ where: { organizationId } });
    await admin.matchPlayer.deleteMany({ where: { organizationId } });
    await admin.match.deleteMany({ where: { organizationId } });
    await admin.person.deleteMany({ where: { organizationId } });
    await admin.category.deleteMany({ where: { organizationId } });
    await admin.league.deleteMany({ where: { organizationId } });
    await admin.discipline.deleteMany({ where: { organizationId } });
  });

  it('cada club ve solo sus partidos, jugadores y cambios, y sin club no se ve ninguno', async () => {
    const seen = await withTenant(orgA, async (tx) => [await tx.match.findMany(), await tx.matchPlayer.findMany(), await tx.matchSubstitution.findMany()], app);
    expect(seen.map((rows) => rows.length)).toEqual([1, 2, 1]);
    expect(seen.flat().every((row) => row.organizationId === orgA)).toBe(true);
    for (const read of [() => app.match.findMany(), () => app.matchPlayer.findMany(), () => app.matchSubstitution.findMany()]) expect(await read().catch(() => [])).toEqual([]);
  });

  it('un club no escribe en los de otro, no mezcla jugadores ajenos y nadie borra', async () => {
    const [a, b] = [made[orgA]!, made[orgB]!];
    expect((await withTenant(orgA, (tx) => tx.match.updateMany({ where: { id: b.matchId }, data: { opponent: 'Otro' } }), app)).count).toBe(0);
    await expect(withTenant(orgA, (tx) => tx.match.create({ data: matchOf(orgB, b.leagueId, userA) }), app)).rejects.toThrow(/row-level security/);
    await expect(withTenant(orgA, (tx) => tx.match.create({ data: matchOf(orgA, b.leagueId, userA) }), app)).rejects.toThrow();
    await expect(withTenant(orgA, (tx) => tx.matchPlayer.create({ data: { organizationId: orgA, matchId: a.matchId, personId: b.personId, starter: true } }), app)).rejects.toThrow();
    await expect(withTenant(orgA, (tx) => tx.matchPlayer.create({ data: { organizationId: orgA, matchId: b.matchId, personId: a.personId, starter: true } }), app)).rejects.toThrow();
    for (const remove of [(tx: Tx) => tx.match.deleteMany(), (tx: Tx) => tx.matchPlayer.deleteMany(), (tx: Tx) => tx.matchSubstitution.deleteMany()]) {
      await expect(withTenant(orgA, remove, app)).rejects.toThrow(/permission denied/);
    }
  });
});

describe('aislamiento de las mediciones (RLS)', () => {
  const people: Record<string, string> = {};
  const of = (organizationId: string, personId: string, createdByUserId: string) => ({ organizationId, personId, createdByUserId, measuredOn: new Date('2026-05-02'), heightMm: 1500 });
  beforeAll(async () => {
    for (const [organizationId, userId, accountId] of [[orgA, userA, accountA], [orgB, userB, accountB]] as const) {
      const category = await admin.category.create({ data: { organizationId, name: 'Medido' } });
      const person = await admin.person.create({ data: { organizationId, accountId, categoryId: category.id, firstName: 'Leo', lastName: 'Mide', joinedOn: new Date('2026-01-01') } });
      people[organizationId] = person.id;
      await admin.bodyMeasurement.create({ data: of(organizationId, person.id, userId) });
    }
  });
  afterAll(async () => {
    const organizationId = { in: [orgA, orgB] };
    await admin.bodyMeasurement.deleteMany({ where: { organizationId } });
    await admin.person.deleteMany({ where: { organizationId } });
    await admin.category.deleteMany({ where: { organizationId } });
  });

  it('cada club ve solo las suyas, y sin club no se ve ninguna', async () => {
    const seen = await withTenant(orgA, (tx) => tx.bodyMeasurement.findMany({ select: { organizationId: true } }), app);
    expect(seen).toEqual([{ organizationId: orgA }]);
    expect(await app.bodyMeasurement.findMany().catch(() => [])).toEqual([]);
  });

  it('un club no escribe en las de otro, y una medición no se cambia ni se borra', async () => {
    await expect(withTenant(orgA, (tx) => tx.bodyMeasurement.create({ data: of(orgB, people[orgB]!, userA) }), app)).rejects.toThrow(/row-level security/);
    await expect(withTenant(orgA, (tx) => tx.bodyMeasurement.create({ data: of(orgA, people[orgB]!, userA) }), app)).rejects.toThrow();
    expect((await withTenant(orgA, (tx) => tx.bodyMeasurement.updateMany({ where: { organizationId: orgB }, data: { voidedAt: new Date() } }), app)).count).toBe(0);
    await expect(withTenant(orgA, (tx) => tx.bodyMeasurement.updateMany({ data: { heightMm: 1 } }), app)).rejects.toThrow(/permission denied/);
    await expect(withTenant(orgA, (tx) => tx.bodyMeasurement.deleteMany(), app)).rejects.toThrow(/permission denied/);
  });
});

describe('aislamiento de la antropometría (RLS)', () => {
  const people: Record<string, string> = {};
  const of = (organizationId: string, personId: string, createdByUserId: string) => ({ organizationId, personId, createdByUserId, requestId: randomUUID(), measuredOn: new Date('2026-05-02'), tricepsFold: 95 });
  beforeAll(async () => {
    for (const [organizationId, userId, accountId] of [[orgA, userA, accountA], [orgB, userB, accountB]] as const) {
      const category = await admin.category.create({ data: { organizationId, name: 'Antropometría' } });
      const person = await admin.person.create({ data: { organizationId, accountId, categoryId: category.id, firstName: 'Leo', lastName: 'Pliegue', joinedOn: new Date('2026-01-01') } });
      people[organizationId] = person.id;
      await admin.anthropometry.create({ data: of(organizationId, person.id, userId) });
    }
  });
  afterAll(async () => {
    const organizationId = { in: [orgA, orgB] };
    await admin.anthropometry.deleteMany({ where: { organizationId } });
    await admin.person.deleteMany({ where: { organizationId } });
    await admin.category.deleteMany({ where: { organizationId } });
  });

  it('cada club ve solo las suyas, y sin club no se ve ninguna', async () => {
    const seen = await withTenant(orgA, (tx) => tx.anthropometry.findMany({ select: { organizationId: true } }), app);
    expect(seen).toEqual([{ organizationId: orgA }]);
    expect(await app.anthropometry.findMany().catch(() => [])).toEqual([]);
  });

  it('un club no escribe en las de otro, y una toma no se cambia ni se borra', async () => {
    await expect(withTenant(orgA, (tx) => tx.anthropometry.create({ data: of(orgB, people[orgB]!, userA) }), app)).rejects.toThrow(/row-level security/);
    await expect(withTenant(orgA, (tx) => tx.anthropometry.create({ data: of(orgA, people[orgB]!, userA) }), app)).rejects.toThrow();
    expect((await withTenant(orgA, (tx) => tx.anthropometry.updateMany({ where: { organizationId: orgB }, data: { voidedAt: new Date() } }), app)).count).toBe(0);
    await expect(withTenant(orgA, (tx) => tx.anthropometry.updateMany({ data: { tricepsFold: 90 } }), app)).rejects.toThrow(/permission denied/);
    await expect(withTenant(orgA, (tx) => tx.anthropometry.deleteMany(), app)).rejects.toThrow(/permission denied/);
  });
});

describe('aislamiento de los planteles asignados (RLS)', () => {
  const ids: Record<string, { membershipId: string; leagueId: string; disciplineId: string }> = {};
  beforeAll(async () => {
    for (const organizationId of [orgA, orgB]) {
      const membership = await admin.organizationMembership.findFirstOrThrow({ where: { organizationId } });
      const discipline = await admin.discipline.create({ data: { organizationId, name: 'Vóley' } });
      const league = await admin.league.create({ data: { organizationId, disciplineId: discipline.id, name: 'Interna' } });
      await admin.squadAssignment.create({ data: { organizationId, membershipId: membership.id, leagueId: league.id, category: 'Sub 13' } });
      ids[organizationId] = { membershipId: membership.id, leagueId: league.id, disciplineId: discipline.id };
    }
  });
  afterAll(async () => {
    const organizationId = { in: [orgA, orgB] };
    await admin.squadAssignment.deleteMany({ where: { organizationId } });
    await admin.league.deleteMany({ where: { organizationId } });
    await admin.discipline.deleteMany({ where: { organizationId } });
  });

  it('cada club ve solo los suyos, y sin club no se ve ninguno', async () => {
    const seen = await withTenant(orgA, (tx) => tx.squadAssignment.findMany({ select: { organizationId: true } }), app);
    expect(seen).toEqual([{ organizationId: orgA }]);
    expect(await app.squadAssignment.findMany().catch(() => [])).toEqual([]);
  });

  it('la API no asigna ni quita planteles por su cuenta, ni siquiera en su club', async () => {
    for (const organizationId of [orgA, orgB]) {
      const { membershipId, leagueId } = ids[organizationId]!;
      await expect(withTenant(orgA, (tx) => tx.squadAssignment.create({ data: { organizationId, membershipId, leagueId } }), app)).rejects.toThrow(/permission denied/);
    }
    await expect(withTenant(orgA, (tx) => tx.squadAssignment.updateMany({ data: { category: null } }), app)).rejects.toThrow(/permission denied/);
    await expect(withTenant(orgA, (tx) => tx.squadAssignment.deleteMany(), app)).rejects.toThrow(/permission denied/);
  });
});
