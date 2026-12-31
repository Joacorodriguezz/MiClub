import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomSecret } from '../../testing/helpers';

/**
 * El rol dueño de la base en Azure NO es superusuario ni tiene BYPASSRLS (en CI y en muchas
 * máquinas sí, y así un problema de RLS pasa sin verse). Acá se arma una base descartable con un
 * dueño así, se le aplican las migraciones reales y se comprueba qué ve y qué no puede hacer.
 *
 * Necesita que `DATABASE_URL` pueda crear roles y bases (la de los tests: superusuario).
 */
const suffix = randomUUID().replace(/-/g, '').slice(0, 12);
const ownerName = `seg_owner_${suffix}`;
const database = `seg_own_${suffix}`;
const password = randomSecret();
const MIGRATIONS = path.resolve(__dirname, '../../../prisma/migrations');

const adminUrl = () => new URL(process.env.DATABASE_URL!);
const urlFor = (user?: { name: string; password: string }) => {
  const url = adminUrl();
  url.pathname = `/${database}`;
  if (user) {
    url.username = user.name;
    url.password = user.password;
  }
  return url.toString();
};

let cluster: Client;
let superuser: Client;
let owner: Client;
const orgA = randomUUID();
const orgB = randomUUID();

const tables = async (client: Client) =>
  (await client.query<{ relname: string }>(
    `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relforcerowsecurity ORDER BY relname`,
  )).rows.map((r) => r.relname);

beforeAll(async () => {
  cluster = new Client({ connectionString: process.env.DATABASE_URL });
  await cluster.connect();
  await cluster.query(`CREATE ROLE "${ownerName}" LOGIN CREATEROLE NOSUPERUSER NOBYPASSRLS PASSWORD '${password}'`);
  await cluster.query(`CREATE DATABASE "${database}" OWNER "${ownerName}"`);
  owner = new Client({ connectionString: urlFor({ name: ownerName, password }) });
  await owner.connect();
  for (const name of readdirSync(MIGRATIONS, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
    await owner.query(readFileSync(path.join(MIGRATIONS, name, 'migration.sql'), 'utf8'));
  }
  superuser = new Client({ connectionString: urlFor() });
  await superuser.connect();
  for (const [id, name] of [[orgA, 'A'], [orgB, 'B']]) {
    await superuser.query('INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3)', [id, name, `own-${id!.slice(0, 8)}`]);
    await superuser.query('INSERT INTO disciplines (organization_id, name) VALUES ($1, $2)', [id, 'Fútbol']);
    await superuser.query('INSERT INTO accounts (organization_id, name) VALUES ($1, $2)', [id, `Familia ${name}`]);
  }
}, 120_000);

afterAll(async () => {
  await Promise.allSettled([owner?.end(), superuser?.end()]);
  await cluster.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
  await cluster.query(`DROP ROLE IF EXISTS "${ownerName}"`);
  await cluster.end();
});

describe('nombre de la cuenta de una sola persona (migración)', () => {
  const sql = readFileSync(path.join(MIGRATIONS, '20261231300000_single_person_account_name', 'migration.sql'), 'utf8');
  /** De a una sentencia, como psql: así un fallo a mitad deja aplicado lo anterior, salvo que vaya en una transacción. */
  const run = async () => {
    const client = new Client({ connectionString: urlFor({ name: ownerName, password }) });
    await client.connect();
    try {
      for (const statement of sql.split(/;\s*$/m).filter((s) => s.trim())) await client.query(statement);
    } finally {
      await client.end();
    }
  };
  const forced = async () => (await tables(superuser)).filter((t) => ['people', 'accounts', 'audit_logs'].includes(t));
  const names: Record<string, string> = {};
  const nameOf = async (key: string) => (await superuser.query('SELECT name FROM accounts WHERE id = $1', [names[key]])).rows[0].name;

  beforeAll(async () => {
    const type = (await superuser.query(`INSERT INTO categories (organization_id, name) VALUES ($1, 'Activo') RETURNING id`, [orgA])).rows[0].id;
    for (const [key, people] of Object.entries({ 'Familia Acosta': ['Ana'], 'Familia Acosta - paga la abuela': ['Eva'], 'Familia Otra': ['Leo'], 'familia acosta': ['Pía'], 'Familia Acosta ': ['Noé', 'Luz'] })) {
      names[key] = (await superuser.query('INSERT INTO accounts (organization_id, name) VALUES ($1, $2) RETURNING id', [orgA, key])).rows[0].id;
      for (const first of people) {
        await superuser.query(`INSERT INTO people (organization_id, account_id, category_id, first_name, last_name, joined_on) VALUES ($1, $2, $3, $4, 'Acosta', '2026-01-01')`, [orgA, names[key], type, first]);
      }
    }
  });

  it('si falla a mitad no queda nada cambiado y RLS sigue forzada', async () => {
    await superuser.query(`ALTER TABLE audit_logs ADD CONSTRAINT falla_a_mitad CHECK (entity <> 'account') NOT VALID`);
    try {
      await expect(run()).rejects.toThrow(/falla_a_mitad/);
    } finally {
      await superuser.query('ALTER TABLE audit_logs DROP CONSTRAINT falla_a_mitad');
    }
    expect(await forced()).toEqual(['accounts', 'audit_logs', 'people']);
    expect(await nameOf('Familia Acosta')).toBe('Familia Acosta');
  });

  it('renombra solo «Familia» más el apellido exacto; lo que eligió el club queda', async () => {
    await run();
    expect(await nameOf('Familia Acosta')).toBe('Acosta, Ana');
    for (const kept of ['Familia Acosta - paga la abuela', 'Familia Otra', 'familia acosta', 'Familia Acosta ']) expect(await nameOf(kept)).toBe(kept);
    expect(await forced()).toEqual(['accounts', 'audit_logs', 'people']);
    expect((await superuser.query(`SELECT before, after FROM audit_logs WHERE entity = 'account'`)).rows).toEqual([{ before: { name: 'Familia Acosta' }, after: { name: 'Acosta, Ana' } }]);
  });
});

describe('rol dueño sin superusuario ni BYPASSRLS', () => {
  it('no es superusuario ni saltea RLS', async () => {
    const { rows } = await owner.query('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user');
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it('lee todas las filas de todas las tablas con RLS forzada (backup, verificación, migraciones de datos)', async () => {
    const forced = await tables(owner);
    expect(forced).toContain('disciplines');
    expect(forced).toContain('enrollment_season_exceptions');
    for (const table of forced) {
      const policy = await owner.query(
        `SELECT 1 FROM pg_policy WHERE polrelid = $1::regclass AND polcmd IN ('r', '*')
           AND (SELECT oid FROM pg_roles WHERE rolname = current_user) = ANY (polroles)`,
        [`public."${table}"`],
      );
      expect(policy.rowCount, `${table} sin lectura del dueño`).toBeGreaterThan(0);
      const count = `SELECT count(*)::int AS n FROM "${table}"`;
      expect((await owner.query(count)).rows[0].n, table).toBe((await superuser.query(count)).rows[0].n);
    }
    expect((await owner.query('SELECT count(*)::int AS n FROM disciplines')).rows[0].n).toBe(2);
  });

  it('la lectura no le da escritura sobre las tablas que no la necesitan', async () => {
    await expect(owner.query('INSERT INTO disciplines (organization_id, name) VALUES ($1, $2)', [orgA, 'Vóley']))
      .rejects.toThrow(/row-level security/);
    expect((await owner.query('UPDATE accounts SET name = $1', ['x'])).rowCount).toBe(0);
    expect((await owner.query('DELETE FROM disciplines')).rowCount).toBe(0);
  });

  it('las políticas del dueño no alcanzan a los roles de los clubes ni de los socios', async () => {
    const { rows } = await owner.query<{ polname: string; roles: string[] }>(
      `SELECT polname, ARRAY(SELECT rolname::text FROM pg_roles WHERE oid = ANY (polroles)) AS roles
       FROM pg_policy WHERE (SELECT oid FROM pg_roles WHERE rolname = current_user) = ANY (polroles)`,
    );
    for (const row of rows) expect(row.roles, row.polname).toEqual([ownerName]);
    const { rows: members } = await owner.query(
      `SELECT pg_has_role('miclub_app', current_user, 'MEMBER') AS app, pg_has_role('miclub_member', current_user, 'MEMBER') AS member`,
    );
    expect(members[0]).toEqual({ app: false, member: false });
    // El aislamiento del runtime no cambia: con el club A no se ve el B.
    for (const role of ['miclub_app', 'miclub_member']) {
      await superuser.query('BEGIN');
      await superuser.query(`SET LOCAL ROLE ${role}`);
      await superuser.query(`SELECT set_config('app.organization_id', $1, true)`, [orgA]);
      const seen = await superuser.query('SELECT count(*)::int AS n FROM disciplines WHERE organization_id = $1', [orgB]);
      expect(seen.rows[0].n, role).toBe(0);
      await superuser.query('ROLLBACK');
    }
  });
});
