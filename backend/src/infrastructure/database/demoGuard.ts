import type { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';
import { isDemoMode } from '../../config/demoMode';

/**
 * Guarda del modo demo: las cuentas de demo tienen una contraseña conocida y el cobro es simulado,
 * así que en modo demo no se toca una base que tenga clubes reales.
 *
 * El marcador es una fila en `auth.verification` que escribe SOLO el seed, y solo después de comprobar
 * que la base no tenía otros clubes. Desde ahí la base es de demo y los clubes que se creen durante la
 * demostración no molestan. La API no puede escribir ese identificador (Better Auth usa otros).
 * Va en esa tabla para no sumar una migración.
 */
export const DEMO_DATABASE_MARKER = 'miclub:demo-database';

const DEMO_DOMAIN = 'demo.miclub.test';

/** Los clubes que crea el seed, con la cuenta de demo dueña de cada uno. */
export const DEMO_SEED_CLUBS = {
  alerces: { name: 'Club Atlético Los Alerces', owner: `dueno.alerces@${DEMO_DOMAIN}` },
  lago: { name: 'Club Náutico Lago Azul', owner: `dueno.lagoazul@${DEMO_DOMAIN}` },
  granSur: { name: 'Club Deportivo Gran Sur', owner: `dueno.gransur@${DEMO_DOMAIN}` },
} as const;

/** La conexión del rol `miclub_auth` (un `pg.Pool`). */
export interface AuthQueryable {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

export interface ClubMembership {
  ownerEmail: string;
  organizationId: string;
  name: string;
  role: string;
}

/** Clubes que no son los del seed: ni el nombre ni la cuenta dueña coinciden. */
export function foreignClubs(memberships: readonly ClubMembership[]): string[] {
  const seed = Object.values(DEMO_SEED_CLUBS);
  const clubs = new Set(memberships.map((m) => m.organizationId));
  const own = new Set(
    memberships
      .filter((m) => m.role === 'OWNER' && seed.some((club) => club.name === m.name && club.owner === m.ownerEmail))
      .map((m) => m.organizationId),
  );
  return [...clubs].filter((id) => !own.has(id));
}

async function isMarked(auth: AuthQueryable): Promise<boolean> {
  const { rows } = await auth.query('SELECT 1 FROM auth."verification" WHERE "identifier" = $1 LIMIT 1', [DEMO_DATABASE_MARKER]);
  return rows.length > 0;
}

/**
 * Falla si la base no está marcada como de demo y tiene clubes que no son los del seed.
 * El rol de runtime no puede listar clubes (RLS): se recorren las cuentas con `app_my_organizations`.
 * Los clubes dados de baja no cuentan.
 */
export async function assertDemoDatabase(runtime: PrismaClient, auth: AuthQueryable): Promise<void> {
  if (await isMarked(auth)) return;
  const users = (await auth.query('SELECT "id", "email" FROM auth."user"')).rows as { id: string; email: string }[];
  if (users.length === 0) return;
  const emails = new Map(users.map((u) => [u.id, u.email]));
  const rows = await runtime.$queryRaw<{ user_id: string; id: string; name: string; role: string }[]>`
    SELECT u.id::text AS user_id, o.id::text AS id, o.name, o.role
    FROM unnest(${users.map((u) => u.id)}::uuid[]) AS u(id)
    CROSS JOIN LATERAL app_my_organizations(u.id) AS o`;
  const foreign = foreignClubs(rows.map((r) => ({ ownerEmail: emails.get(r.user_id) ?? '', organizationId: r.id, name: r.name, role: r.role })));
  if (foreign.length > 0) {
    throw new Error(`Modo demo: la base tiene ${foreign.length} club(es) que no son de la demo. Usá una base vacía o exclusiva de la demo.`);
  }
}

/** Para los procesos sin identidad (jobs): en modo demo abre su propia conexión de `miclub_auth`. */
export async function assertDemoDatabaseFromEnv(runtime: PrismaClient, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (!isDemoMode(env)) return;
  const connectionString = env.AUTH_DATABASE_URL?.trim();
  if (!connectionString) throw new Error('Modo demo: falta AUTH_DATABASE_URL para comprobar que la base es de la demo.');
  const pool = new Pool({ connectionString, max: 1 });
  try {
    await assertDemoDatabase(runtime, pool);
  } finally {
    await pool.end();
  }
}

/** Marca la base como de demo. Solo el seed, después de `assertDemoDatabase`. */
export async function markDemoDatabase(auth: AuthQueryable): Promise<void> {
  if (await isMarked(auth)) return;
  await auth.query(
    `INSERT INTO auth."verification" ("identifier", "value", "expiresAt") VALUES ($1, 'demo', '9999-01-01T00:00:00Z')`,
    [DEMO_DATABASE_MARKER],
  );
}
