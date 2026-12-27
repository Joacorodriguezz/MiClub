/**
 * Tamaño y tiempos de espera de los pools de la API, por entorno.
 *
 * Los valores por defecto están pensados para una base chica (~35 conexiones útiles) con DOS réplicas:
 * cada réplica usa como mucho 8 (runtime) + 3 (socios) + 4 (identidad) = 15, 30 entre las dos, y quedan
 * libres para las migraciones, `npm run jobs` y una consola. Con más réplicas o una base más grande,
 * se ajusta por variable.
 */
export interface PoolTimeouts {
  /** Cuánto se espera una conexión nueva o libre del pool antes de fallar. */
  connectionTimeoutMs: number;
  /** Cuánto queda abierta una conexión sin uso. */
  idleTimeoutMs: number;
  /** Cuánto espera una transacción interactiva por una conexión (Prisma `maxWait`, 2 s si no se fija). */
  transactionMaxWaitMs: number;
}

export interface PoolSettings extends PoolTimeouts {
  runtimeMax: number;
  memberMax: number;
  authMax: number;
}

export const DEFAULT_POOL: PoolSettings = {
  runtimeMax: 8,
  memberMax: 3,
  authMax: 4,
  connectionTimeoutMs: 5_000,
  idleTimeoutMs: 30_000,
  transactionMaxWaitMs: 5_000,
};

/** Entero entre `min` y `max`; vacío, mal escrito o fuera de rango usa el valor por defecto. */
function read(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(value?.trim() || NaN);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

export function readPoolSettings(env: NodeJS.ProcessEnv = process.env): PoolSettings {
  return {
    runtimeMax: read(env.DB_POOL_RUNTIME_MAX, DEFAULT_POOL.runtimeMax, 1, 200),
    memberMax: read(env.DB_POOL_MEMBER_MAX, DEFAULT_POOL.memberMax, 1, 200),
    authMax: read(env.DB_POOL_AUTH_MAX, DEFAULT_POOL.authMax, 1, 200),
    connectionTimeoutMs: read(env.DB_CONNECTION_TIMEOUT_MS, DEFAULT_POOL.connectionTimeoutMs, 100, 120_000),
    idleTimeoutMs: read(env.DB_IDLE_TIMEOUT_MS, DEFAULT_POOL.idleTimeoutMs, 1_000, 3_600_000),
    transactionMaxWaitMs: read(env.DB_TRANSACTION_MAX_WAIT_MS, DEFAULT_POOL.transactionMaxWaitMs, 100, 120_000),
  };
}
