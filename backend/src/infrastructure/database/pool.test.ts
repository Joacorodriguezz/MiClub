import { describe, expect, it } from 'vitest';
import { DEFAULT_POOL, readPoolSettings } from './pool';

describe('pools de la base', () => {
  it('por defecto dos réplicas entran en ~35 conexiones útiles, con margen para migrar y correr trabajos', () => {
    const { runtimeMax, memberMax, authMax } = readPoolSettings({});
    expect(2 * (runtimeMax + memberMax + authMax)).toBeLessThanOrEqual(32);
    expect(readPoolSettings({}).jobsMax).toBeLessThan(runtimeMax);
    expect(readPoolSettings({ DB_POOL_JOBS_MAX: '1' }).jobsMax).toBe(1);
  });

  it('se configuran por entorno', () => {
    expect(readPoolSettings({
      DB_POOL_RUNTIME_MAX: '20', DB_POOL_MEMBER_MAX: '5', DB_POOL_AUTH_MAX: '6',
      DB_CONNECTION_TIMEOUT_MS: '1500', DB_IDLE_TIMEOUT_MS: '10000', DB_TRANSACTION_MAX_WAIT_MS: '2500',
    })).toEqual({ runtimeMax: 20, memberMax: 5, authMax: 6, jobsMax: 2, connectionTimeoutMs: 1500, idleTimeoutMs: 10_000, transactionMaxWaitMs: 2500 });
  });

  it('un valor vacío, mal escrito o fuera de rango no deja el pool sin límite ni en cero', () => {
    for (const bad of ['', ' ', 'mucho', '0', '-3', '2.5', '100000']) {
      expect(readPoolSettings({ DB_POOL_RUNTIME_MAX: bad, DB_CONNECTION_TIMEOUT_MS: bad }).runtimeMax).toBe(DEFAULT_POOL.runtimeMax);
    }
    expect(readPoolSettings({ DB_CONNECTION_TIMEOUT_MS: '0' }).connectionTimeoutMs).toBe(DEFAULT_POOL.connectionTimeoutMs);
  });
});
