import type { PrismaClient } from '@prisma/client';
import { readPoolSettings } from './pool';
import { createPrismaClient } from './prismaClient';

/** La conexión no es un rol de runtime: es superuser o tiene BYPASSRLS. */
export class RuntimeRoleRejected extends Error {
  constructor() {
    super('runtime role rejected');
  }
}

/**
 * Cliente de la API para auth y `withTenant`.
 * Recibe la URL ya resuelta: no lee `DATABASE_URL` ni cae al rol de migraciones.
 */
export function createRuntimeClient(databaseUrl: string, env: NodeJS.ProcessEnv = process.env): PrismaClient {
  const settings = readPoolSettings(env);
  return createPrismaClient(databaseUrl, { maxConnections: settings.runtimeMax, timeouts: settings });
}

/**
 * Cliente de las rutas del socio: la misma conexión de runtime (asume `miclub_member` en `withMember`),
 * con pool propio y más chico, para que los socios no le saquen conexiones al equipo del club ni al revés.
 */
export function createMemberClient(databaseUrl: string, env: NodeJS.ProcessEnv = process.env): PrismaClient {
  const settings = readPoolSettings(env);
  return createPrismaClient(databaseUrl, { maxConnections: settings.memberMax, timeouts: settings });
}

/** Cliente del proceso de trabajos (`jobs.ts` y el programado): pool chico, no le saca conexiones a la API. */
export function createJobsClient(databaseUrl: string, env: NodeJS.ProcessEnv = process.env): PrismaClient {
  const settings = readPoolSettings(env);
  return createPrismaClient(databaseUrl, { maxConnections: settings.jobsMax, timeouts: settings });
}

const acceptedClients = new WeakSet<PrismaClient>();

/**
 * Falla si `current_user` de esta conexión es superuser o tiene BYPASSRLS.
 * No lee datos de ningún club.
 */
export async function assertRuntimeConnection(client: PrismaClient): Promise<void> {
  if (acceptedClients.has(client)) {
    return;
  }

  const rows = await client.$queryRaw<{ rolsuper: boolean; rolbypassrls: boolean }[]>`
    SELECT rolsuper, rolbypassrls
    FROM pg_roles
    WHERE rolname = current_user
  `;
  const role = rows[0];
  if (!role || role.rolsuper || role.rolbypassrls) {
    throw new RuntimeRoleRejected();
  }
  acceptedClients.add(client);
}
