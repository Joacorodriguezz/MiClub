import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import type { PoolTimeouts } from './pool';

export type PrismaClientOptions = {
  /**
   * Tamaño máximo del pool. Los tests de aislamiento usan 1 para forzar que
   * todas las queries pasen por la misma conexión.
   */
  maxConnections?: number;
  /** Ver `PoolTimeouts`. Sin ellos, los del driver (espera sin límite) y los de Prisma. */
  timeouts?: PoolTimeouts;
};

/**
 * Cliente Prisma con el driver de Postgres (`@prisma/adapter-pg`).
 * Prisma 7 no acepta `datasourceUrl`: la conexión va en el adapter.
 * El pool no conecta al construirse; un error de conexión aparece en la primera query.
 */
export function createPrismaClient(databaseUrl: string | undefined, options?: PrismaClientOptions): PrismaClient {
  const timeouts = options?.timeouts;
  const adapter = new PrismaPg({
    connectionString: databaseUrl,
    ...(options?.maxConnections !== undefined ? { max: options.maxConnections } : {}),
    ...(timeouts ? { connectionTimeoutMillis: timeouts.connectionTimeoutMs, idleTimeoutMillis: timeouts.idleTimeoutMs } : {}),
  });
  return new PrismaClient({ adapter, ...(timeouts ? { transactionOptions: { maxWait: timeouts.transactionMaxWaitMs } } : {}) });
}
