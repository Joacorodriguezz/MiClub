import { randomBytes } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import type { PrismaClient } from '@prisma/client';
import { readAuthEnv } from '../config/auth';
import { isDemoMode } from '../config/demoMode';
import { isProductionLike } from '../config/environment';
import { createCrypto } from '../infrastructure/crypto/crypto';
import { createRuntimeClient } from '../infrastructure/database/runtimeClient';
import { withTenant } from '../infrastructure/database/tenant';
import { log } from '../infrastructure/logging/logger';
import { createIdentity, type Identity } from '../modules/auth/identity';
import { assertDemoDatabase, DEMO_SEED_CLUBS, markDemoDatabase } from '../infrastructure/database/demoGuard';
import { passwordProblem } from '../modules/auth/password';
import { createBillingPeriod, issueBillingPeriod } from '../modules/finance/billing-periods.service';
import { previewFees } from '../modules/finance/fees.service';
import { hashInvitationToken } from '../modules/memberships/invitation-tokens';
import { PERMISSION_TEMPLATES, type Permission } from '../modules/memberships/permissions';
import { recordManualPayment } from '../modules/payments/payments.service';
import { createAccount, createCategory } from '../modules/people/people.service';
import { todayInArgentina } from '../shared/utils/dates';
import { LARGE_FAMILY_NAMES, seedLargeClub } from './large';
import { SIMULATED } from '../infrastructure/payments/info';

/**
 * Datos de demostración para el entorno local (`docker compose up`). 100 % inventados:
 * clubes, personas, DNI, teléfonos y mails de un dominio reservado (`.test`).
 *
 * - Es idempotente: correrlo dos veces no duplica nada (cuentas, clubes, vínculos).
 * - Usa los mismos servicios y funciones que la API (no escribe tablas por fuera de RLS).
 * - Se NIEGA a correr con `NODE_ENV=production` (en la nube solo en modo demo), y la contraseña de las cuentas sale de `DEMO_PASSWORD`.
 */

/**
 * La contraseña de las cuentas de demo NO está en el repo: sale de `DEMO_PASSWORD`
 * (la genera `npm run local:init`). Sin ella, o con una que no pasa la política, el seed no corre.
 */
export function readDemoPassword(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.DEMO_PASSWORD?.trim();
  if (!value) throw new Error('Falta DEMO_PASSWORD: corré `npm run local:init` (genera el .env del compose con una contraseña aleatoria).');
  const problem = passwordProblem(value);
  if (problem) throw new Error(`DEMO_PASSWORD no sirve: ${problem}`);
  return value;
}
const DOMAIN = 'demo.miclub.test';
const mail = (name: string) => `${name}@${DOMAIN}`;

/** Socio del club grande: solo existe con `SEED_LARGE=1`. */
const LARGE_FAMILY = { email: mail('familia.gransur'), name: 'Familia de Gran Sur' };
export const DEMO_USERS = {
  ownerAlerces: { email: mail('dueno.alerces'), name: 'Rosa Quiroga' },
  adminAlerces: { email: mail('tesoreria.alerces'), name: 'Martín Paz' },
  collectorAlerces: { email: mail('cobrador.alerces'), name: 'Lucía Ferro' },
  ownerLago: { email: mail('dueno.lagoazul'), name: 'Julián Berti' },
  family: { email: mail('familia.ibarra'), name: 'Marcela Ibarra' },
  both: { email: mail('socio.doble'), name: 'Diego Funes' },
} as const;

const CLUBS = {
  alerces: { name: DEMO_SEED_CLUBS.alerces.name, color: '#1b6b4a' },
  lago: { name: DEMO_SEED_CLUBS.lago.name, color: '#1f4e8c' },
} as const;

const FIRST = ['Ana', 'Luis', 'Marta', 'Juan', 'Sofía', 'Pedro', 'Elena', 'Bruno', 'Carla', 'Hugo', 'Irene', 'Nicolás'];
const LAST = ['Gómez', 'Pérez', 'Acosta', 'Benítez', 'Sosa', 'Molina', 'Ferreyra', 'Ledesma', 'Ojeda', 'Villalba', 'Rivas', 'Campos'];
const SEED_TX_MS = 120_000;
/** Patrón de pagos de la familia de la demo: el mes más viejo pago, el siguiente en parte y el último sin pagar. */
const FAMILY_PATTERN = 200;
/** Día en que vencen las cuotas de la demo. */
const DUE_DAY = 10;
/** Dueña del club grande (`SEED_LARGE=1`). */
const LARGE_OWNER = { email: DEMO_SEED_CLUBS.granSur.owner, name: 'Silvia Arrieta' };
const day = (year: number, month: number, date: number) => new Date(Date.UTC(year, month - 1, date));

export function assertNotProduction(env: NodeJS.ProcessEnv = process.env): void {
  if (isProductionLike(env) && !isDemoMode(env)) {
    throw new Error('El seed de demostración solo corre con NODE_ENV=development o test, o en modo demo (config/demoMode.ts): nunca en producción (ni sin NODE_ENV).');
  }
}

interface Deps {
  runtime: PrismaClient;
  identity: Identity;
  /** Contraseña de las cuentas de demo (`readDemoPassword()`). */
  password: string;
  encryptionKey?: string;
}

async function ensureAccount(deps: Deps, user: { email: string; name: string }): Promise<{ authUserId: string; userId: string }> {
  const email = user.email.toLowerCase();
  const authUserId = (await deps.identity.findUserIdByEmail(email))
    ?? (await deps.identity.createUser({ email, password: deps.password, name: user.name })).id;
  const [row] = await deps.runtime.$queryRaw<{ id: string }[]>`SELECT app_ensure_user(${authUserId}::uuid, ${email}) AS id`;
  return { authUserId, userId: row!.id };
}

async function ensureClub(deps: Deps, owner: { authUserId: string; email: string; userId: string }, club: { name: string; color: string; secondaryColor?: string }): Promise<string> {
  const slug = `${club.name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-demo`;
  // Por slug y no por nombre: el nombre y los colores se cambian desde la app, y no se pisan.
  const mine = await deps.runtime.$queryRaw<{ id: string }[]>`SELECT id FROM app_my_organizations(${owner.authUserId}::uuid)`;
  for (const { id } of mine) {
    const found = await withTenant(id, (tx) => tx.organization.findFirst({ where: { id, slug }, select: { id: true } }), deps.runtime);
    if (found) {
      await ensureTransferRule(deps, id, owner.userId);
      return id;
    }
  }
  const [row] = await deps.runtime.$queryRaw<{ id: string }[]>`
    SELECT app_create_organization(${owner.authUserId}::uuid, ${owner.email}, ${club.name}, ${slug}) AS id`;
  const id = row!.id;
  await withTenant(id, (tx) => tx.organization.update({ where: { id }, data: { color: club.color, secondaryColor: club.secondaryColor ?? null } }), deps.runtime);
  await ensureTransferRule(deps, id, owner.userId);
  return id;
}

/** Enciende la carga solo en clubes demo que todavía no tienen regla. */
async function ensureTransferRule(deps: Deps, organizationId: string, actorUserId: string): Promise<void> {
  await withTenant(organizationId, async (tx) => {
    if (await tx.collectionRules.findUnique({ where: { organizationId } })) return;
    await tx.collectionRules.create({ data: { organizationId, updatedByUserId: actorUserId, transfersEnabled: true } });
  }, deps.runtime);
}

const templatePermissions = (id: string): Permission[] => [...PERMISSION_TEMPLATES.find((t) => t.id === id)!.permissions];

/**
 * Suma a una persona del equipo y, la primera vez, le da los permisos de una plantilla (lo hace el dueño,
 * por la función de la base). Si ya tiene permisos no los toca: el dueño pudo haberlos cambiado.
 */
async function ensureStaff(
  deps: Deps, ownerAuthUserId: string, organizationId: string, email: string, permissions: readonly Permission[],
): Promise<void> {
  await deps.runtime.$queryRaw`SELECT app_add_member(${ownerAuthUserId}::uuid, ${organizationId}::uuid, ${email}, 'ADMIN')`;
  const membership = await withTenant(organizationId, (tx) => tx.organizationMembership.findFirstOrThrow({
    where: { organizationId, deletedAt: null, user: { email } },
    select: { id: true, permissions: { where: { revokedAt: null }, select: { id: true } } },
  }), deps.runtime);
  if (membership.permissions.length > 0) return;
  const [row] = await withTenant(organizationId, (tx) => tx.$queryRaw<{ result: string }[]>`
    SELECT app_set_member_permissions(${ownerAuthUserId}::uuid, ${organizationId}::uuid, ${membership.id}::uuid, ${[...permissions]}::text[]) AS result`, deps.runtime);
  if (row?.result !== 'ok') throw new Error(`No se pudieron asignar los permisos de ${email}: ${row?.result}`);
}

/** Vincula una cuenta con una persona por el camino real: invitación + aceptación. Idempotente. */
async function ensureLink(
  deps: Deps,
  club: { id: string; actorAuthUserId: string },
  /** Sin definir si a esa persona le cambiaron el nombre desde la app: no se la vincula de nuevo. */
  personId: string | undefined,
  to: { authUserId: string; userId: string; email: string },
  relation: 'TITULAR' | 'FAMILIAR' | 'TUTOR',
): Promise<void> {
  if (!personId) return;
  const existing = await withTenant(club.id, (tx) =>
    tx.personUserLink.findFirst({ where: { organizationId: club.id, personId, userId: to.userId, revokedAt: null } }), deps.runtime);
  if (existing) return;
  const token = randomBytes(32).toString('base64url');
  const hash = hashInvitationToken(token);
  const [invited] = await deps.runtime.$queryRaw<{ status: string }[]>`
    SELECT status FROM app_create_person_invitation(
      ${club.actorAuthUserId}::uuid, ${club.id}::uuid, ${personId}::uuid, ${to.email}, ${relation}, ${hash}, ${new Date(Date.now() + 3600_000)})`;
  if (invited?.status !== 'ok') throw new Error(`No se pudo invitar a la persona ${personId}: ${invited?.status}`);
  const accepted = await deps.runtime.$queryRaw<{ kind: string }[]>`
    SELECT kind FROM app_accept_invitation(${hash}, ${to.authUserId}::uuid, ${to.email})`;
  if (accepted.length === 0) throw new Error(`No se pudo aceptar la invitación de ${to.email}`);
}

interface SeededClub {
  id: string;
  /** Persona (id) por etiqueta, para vincular cuentas. */
  people: Record<string, string>;
}

/** Padrón y cobranza de un club. Solo si el club no tiene cuentas todavía. */
async function seedClubContent(
  deps: Deps,
  organizationId: string,
  actorUserId: string,
  spec: { accounts: number; family?: boolean; named: { label: string; first: string; last: string; email: string; pays: boolean }[] },
): Promise<SeededClub> {
  const people: Record<string, string> = {};
  const already = await withTenant(organizationId, (tx) => tx.account.count({ where: { organizationId } }), deps.runtime);

  if (already === 0) {
    const [year, month, today] = todayInArgentina().split('-').map(Number) as [number, number, number];
    // Hasta que vence la cuota del mes hace falta un mes más atrás: si no, la demo no tiene ninguna vencida sin pagar.
    const months = (today > DUE_DAY ? [2, 1, 0] : [3, 2, 1, 0]).map((back) => {
      const first = day(year, month - back, 1);
      return { year: first.getUTCFullYear(), month: first.getUTCMonth() + 1 };
    });
    const joinedOn = day(year - 1, 3, 1);

    const accounts: { id: string; payPattern: number }[] = [];
    await withTenant(organizationId, async (tx) => {
      const cats: { id: string }[] = [];
      for (const [name, amountCents] of [['Activo', 1_500_000n], ['Cadete', 850_000n], ['Vitalicio', 0n]] as const) {
        cats.push(await createCategory(tx, organizationId, { name, amountCents, validFrom: joinedOn }, actorUserId));
      }
      const [activo, cadete, vitalicio] = cats as [{ id: string }, { id: string }, { id: string }];
      let n = 0;
      const dni = () => String(90_000_000 + organizationId.charCodeAt(0) * 1000 + n++);

      if (spec.family) {
        // La familia de la demo: una titular y dos hijos (cadetes). Cuota completa de ambos.
        const account = await createAccount(tx, organizationId, {
          phone: '221 000 1001', email: mail('familia.ibarra'),
          people: [
            { firstName: 'Marcela', lastName: 'Ibarra', categoryId: activo.id, dni: dni(), joinedOn },
            { firstName: 'Tomás', lastName: 'Ibarra', categoryId: cadete.id, birthDate: day(year - 12, 5, 3), dni: dni(), joinedOn },
            { firstName: 'Lola', lastName: 'Ibarra', categoryId: cadete.id, birthDate: day(year - 9, 9, 21), dni: dni(), joinedOn },
          ],
        }, actorUserId);
        accounts.push({ id: account.id, payPattern: FAMILY_PATTERN });
        const found = await tx.person.findMany({ where: { accountId: account.id }, orderBy: { firstName: 'asc' } });
        for (const person of found) people[`ibarra-${person.firstName.toLowerCase().replace('á', 'a')}`] = person.id;
      }
      for (const person of spec.named) {
        const account = await createAccount(tx, organizationId, {
          phone: `221 000 ${String(1100 + n)}`, email: person.email,
          people: [{ firstName: person.first, lastName: person.last, categoryId: activo.id, dni: dni(), joinedOn }],
        }, actorUserId);
        // 100 = al día, 0 = sin ningún pago (el socio de los dos clubes: al día en uno y con deuda en el otro).
        accounts.push({ id: account.id, payPattern: person.pays ? 100 : 0 });
        people[person.label] = (await tx.person.findFirstOrThrow({ where: { accountId: account.id } })).id;
      }
      for (let i = 0; i < spec.accounts; i += 1) {
        const last = LAST[i % LAST.length]!;
        const size = i % 6 === 0 ? 2 : 1;
        const account = await createAccount(tx, organizationId, {
          phone: `221 000 ${String(2000 + i)}`,
          people: Array.from({ length: size }, (_, k) => ({
            lastName: last, firstName: FIRST[(i + k * 5) % FIRST.length]!, dni: dni(),
            categoryId: i % 13 === 12 && k === 0 ? vitalicio.id : k === 1 ? cadete.id : activo.id, joinedOn,
          })),
        }, actorUserId);
        accounts.push({ id: account.id, payPattern: i % 10 });
      }
    }, deps.runtime, { timeoutMs: SEED_TX_MS });

    for (const [index, period] of months.entries()) {
      await withTenant(organizationId, async (tx) => {
        const created = await createBillingPeriod(tx, organizationId, { ...period, dueDate: day(period.year, period.month, DUE_DAY) });
        const { items } = await previewFees(tx, organizationId, created.id);
        await issueBillingPeriod(tx, organizationId, created.id, items, actorUserId);
        for (const account of accounts) {
          const fee = items.find((item) => item.accountId === account.id);
          if (!fee || fee.amountCents === 0n) continue;
          const paidAt = new Date(Math.min(day(period.year, period.month, 5).getTime() + 15 * 3600_000, Date.now()));
          // 100 = al día. 0 = sin pagos. FAMILY_PATTERN: pago, parcial y vencida. El resto: cada mes paga un
          // poco menos de gente, y algunos pagan la mitad.
          const family = account.payPattern === FAMILY_PATTERN;
          const full = family ? index === 0 : account.payPattern === 100 || (account.payPattern !== 0 && account.payPattern <= 8 - index * 2);
          const partial = family ? index === 1 : !full && account.payPattern !== 0 && account.payPattern % 3 === 0;
          if (!full && !partial) continue;
          await recordManualPayment(tx, organizationId, {
            accountId: account.id, amountCents: full ? fee.amountCents : fee.amountCents / 2n, method: account.payPattern % 2 ? 'CASH' : 'TRANSFER',
            paidAt, externalReference: null, notes: null,
          }, actorUserId);
        }
      }, deps.runtime, { timeoutMs: SEED_TX_MS });
    }
  }
  // También en una base ya cargada: no pisa lo que haya.
  await connectFakePayments(deps, organizationId, actorUserId);

  // Referencias a las personas (también cuando el contenido ya existía).
  const found = await withTenant(organizationId, (tx) => tx.person.findMany({ where: { organizationId }, select: { id: true, firstName: true, lastName: true } }), deps.runtime);
  for (const person of found) {
    if (person.lastName === 'Ibarra') people[`ibarra-${person.firstName.toLowerCase().replace('á', 'a')}`] = person.id;
    const named = spec.named.find((candidate) => candidate.first === person.firstName && candidate.last === person.lastName);
    if (named) people[named.label] = person.id;
  }
  return { id: organizationId, people };
}

/** Cobro simulado: el club queda "conectado" al proveedor falso del entorno local. */
async function connectFakePayments(deps: Deps, organizationId: string, actorUserId: string): Promise<void> {
  const crypto = createCrypto(deps.encryptionKey);
  if (!crypto) return;
  await withTenant(organizationId, async (tx) => {
    if (await tx.paymentIntegration.findFirst({ where: { organizationId } })) return;
    await tx.paymentIntegration.create({
      data: {
        organizationId, provider: SIMULATED.id, providerUserId: `demo-${organizationId}`,
        accessTokenEnc: crypto.encrypt('demo', organizationId), tokenExpiresAt: day(new Date().getUTCFullYear() + 10, 1, 1),
        connectedByUserId: actorUserId,
      },
    });
  }, deps.runtime);
  // A dónde transferir por fuera de la app. Inventados: no son de nadie.
  await withTenant(organizationId, (tx) =>
    tx.transferDetails.upsert({
      where: { organizationId },
      create: {
        organizationId, alias: 'demo.miclub.cuotas', cbu: '0000003100010000000009', holder: 'Datos de ejemplo',
        notes: 'Es una demostración: no transfieras.', updatedByUserId: actorUserId,
      },
      update: {},
    }), deps.runtime);
}

/**
 * Solo en modo demo: las cuentas de demo (y ninguna otra) vuelven a la contraseña recibida y se cierran
 * sus sesiones. Si un visitante la cambió, volver a correr el seed recupera la demo.
 */
async function restoreDemoAccounts(deps: Deps): Promise<void> {
  const hash = await hashPassword(deps.password);
  for (const { email } of [...Object.values(DEMO_USERS), LARGE_OWNER, LARGE_FAMILY]) {
    const authUserId = await deps.identity.findUserIdByEmail(email);
    if (!authUserId) continue;
    await deps.identity.pool.query(
      `UPDATE auth."account" SET "password" = $1, "updatedAt" = now() WHERE "userId" = $2 AND "providerId" = 'credential'`,
      [hash, authUserId],
    );
    await deps.identity.pool.query('DELETE FROM auth."session" WHERE "userId" = $1', [authUserId]);
  }
}

export async function seedDemo(deps: Deps): Promise<void> {
  assertNotProduction();
  if (isDemoMode()) {
    // Antes de crear cualquier cuenta: en una base con clubes reales no se escribe nada.
    await assertDemoDatabase(deps.runtime, deps.identity.pool);
    await markDemoDatabase(deps.identity.pool);
  }
  const ownerA = await ensureAccount(deps, DEMO_USERS.ownerAlerces);
  const ownerL = await ensureAccount(deps, DEMO_USERS.ownerLago);
  const admin = await ensureAccount(deps, DEMO_USERS.adminAlerces);
  await ensureAccount(deps, DEMO_USERS.collectorAlerces);
  const family = await ensureAccount(deps, DEMO_USERS.family);
  const both = await ensureAccount(deps, DEMO_USERS.both);

  const alercesId = await ensureClub(deps, { ...ownerA, email: DEMO_USERS.ownerAlerces.email }, CLUBS.alerces);
  const lagoId = await ensureClub(deps, { ...ownerL, email: DEMO_USERS.ownerLago.email }, CLUBS.lago);

  const alerces = await seedClubContent(deps, alercesId, ownerA.userId, {
    accounts: 28, family: true,
    named: [
      { label: 'doble-alerces', first: 'Diego', last: 'Funes', email: DEMO_USERS.both.email, pays: false },
      { label: 'admin-alerces', first: 'Martín', last: 'Paz', email: DEMO_USERS.adminAlerces.email, pays: false },
    ],
  });
  const lago = await seedClubContent(deps, lagoId, ownerL.userId, {
    accounts: 9,
    named: [{ label: 'doble-lago', first: 'Diego', last: 'Funes', email: DEMO_USERS.both.email, pays: true }],
  });

  // Un tesorero (maneja la plata) y un cobrador (cobra y avisa): permisos distintos, para ver qué cambia en la pantalla.
  await ensureStaff(deps, ownerA.authUserId, alercesId, DEMO_USERS.adminAlerces.email, templatePermissions('treasurer'));
  await ensureStaff(deps, ownerA.authUserId, alercesId, DEMO_USERS.collectorAlerces.email, templatePermissions('collector'));

  const inAlerces = { id: alercesId, actorAuthUserId: ownerA.authUserId };
  const inLago = { id: lagoId, actorAuthUserId: ownerL.authUserId };
  await ensureLink(deps, inAlerces, alerces.people['ibarra-marcela'], { ...family, email: DEMO_USERS.family.email }, 'TITULAR');
  await ensureLink(deps, inAlerces, alerces.people['ibarra-tomas'], { ...family, email: DEMO_USERS.family.email }, 'TUTOR');
  await ensureLink(deps, inAlerces, alerces.people['ibarra-lola'], { ...family, email: DEMO_USERS.family.email }, 'TUTOR');
  await ensureLink(deps, inAlerces, alerces.people['doble-alerces'], { ...both, email: DEMO_USERS.both.email }, 'TITULAR');
  await ensureLink(deps, inLago, lago.people['doble-lago'], { ...both, email: DEMO_USERS.both.email }, 'TITULAR');
  // El administrativo del club también es socio: ve las dos caras con una sola cuenta.
  await ensureLink(deps, inAlerces, alerces.people['admin-alerces'], { ...admin, email: DEMO_USERS.adminAlerces.email }, 'TITULAR');

  if (isDemoMode()) await restoreDemoAccounts(deps);
}

/**
 * Club grande para probar volumen (1.800 socios, 6 disciplinas, ~500 deudores). Solo con `SEED_LARGE=1`:
 * no forma parte de la demo por defecto, que sigue siendo de los dos clubes chicos.
 */
export async function seedLargeDemo(deps: Deps): Promise<void> {
  assertNotProduction();
  const owner = await ensureAccount(deps, LARGE_OWNER);
  const id = await ensureClub(deps, { ...owner, email: LARGE_OWNER.email }, { name: DEMO_SEED_CLUBS.granSur.name, color: '#1638a8', secondaryColor: '#d81f2a' });
  const result = await seedLargeClub(deps.runtime, id, owner.userId, { months: 10 });
  await connectFakePayments(deps, id, owner.userId);

  // El grupo fijo de tres, con deuda, para recorrer la cuenta del socio con disciplinas.
  const family = await ensureAccount(deps, LARGE_FAMILY);
  const people = await withTenant(id, async (tx) => {
    if (await tx.personUserLink.count({ where: { organizationId: id, userId: family.userId } }) > 0) return [];
    const [row] = await tx.$queryRaw<{ account_id: string }[]>`
      SELECT p.account_id FROM people p WHERE p.organization_id = ${id}::uuid AND p.first_name = ANY(${[...LARGE_FAMILY_NAMES]})
      GROUP BY p.account_id HAVING count(DISTINCT p.first_name) = ${LARGE_FAMILY_NAMES.length}
      ORDER BY min(p.created_at), p.account_id LIMIT 1`;
    return row ? tx.person.findMany({ where: { accountId: row.account_id }, orderBy: { birthDate: 'asc' }, select: { id: true } }) : [];
  }, deps.runtime);
  for (const [i, person] of people.entries()) {
    await ensureLink(deps, { id, actorAuthUserId: owner.authUserId }, person.id, { ...family, email: LARGE_FAMILY.email }, i === 0 ? 'TITULAR' : 'TUTOR');
  }
  log({ level: 'info', msg: result.skipped ? 'El club grande ya tenía datos' : `Club grande listo: ${result.members} socios, ${result.charges} cargos` });
}

async function main(): Promise<void> {
  assertNotProduction();
  const password = readDemoPassword();
  const runtimeUrl = process.env.RUNTIME_DATABASE_URL?.trim();
  const authEnv = readAuthEnv();
  if (!runtimeUrl || !authEnv) {
    throw new Error('Faltan RUNTIME_DATABASE_URL, AUTH_BASE_URL, AUTH_DATABASE_URL o BETTER_AUTH_SECRET.');
  }
  const runtime = createRuntimeClient(runtimeUrl);
  const identity = createIdentity({ env: authEnv });
  try {
    await seedDemo({ runtime, identity, password, encryptionKey: process.env.APP_ENCRYPTION_KEY });
    if (process.env.SEED_LARGE === '1') await seedLargeDemo({ runtime, identity, password, encryptionKey: process.env.APP_ENCRYPTION_KEY });
    log({ level: 'info', msg: 'Seed de demostración listo' });
  } finally {
    await runtime.$disconnect();
    await identity.close();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    log({ level: 'error', msg: error instanceof Error ? error.message : 'Falló el seed' });
    process.exit(1);
  });
}
