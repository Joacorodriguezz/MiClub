import type { PrismaClient } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { withTenant } from './tenant';

const ORG = '00000000-0000-4000-8000-000000000001';

/** Cliente falso: registra las opciones con las que se abre cada transacción. */
function fakeClient() {
  const calls: { options: unknown }[] = [];
  const tx = {
    $executeRawUnsafe: async () => 0,
    $queryRaw: async () => [],
  };
  const client = {
    $transaction: async (fn: (t: typeof tx) => Promise<unknown>, options?: unknown) => {
      calls.push({ options });
      return fn(tx);
    },
  };
  return { client: client as unknown as PrismaClient, calls };
}

describe('withTenant', () => {
  it('sin opciones usa el timeout por defecto de Prisma (no se pasa ninguno)', async () => {
    const { client, calls } = fakeClient();
    await withTenant(ORG, async () => 'ok', client);
    expect(calls[0].options).toBeUndefined();
  });

  it('pasa timeoutMs solo a la transacción que lo pide', async () => {
    const { client, calls } = fakeClient();
    await withTenant(ORG, async () => 'ok', client, { timeoutMs: 30_000 });
    await withTenant(ORG, async () => 'ok', client);
    expect(calls[0].options).toEqual({ timeout: 30_000 });
    expect(calls[1].options).toBeUndefined();
  });

  it('rechaza un organizationId que no es UUID antes de abrir la transacción', async () => {
    const { client, calls } = fakeClient();
    await expect(withTenant('no-uuid', async () => 'ok', client, { timeoutMs: 1 })).rejects.toThrow(
      'organizationId inválido',
    );
    expect(calls).toHaveLength(0);
  });
});
