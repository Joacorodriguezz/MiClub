import { afterAll, describe, expect, it } from 'vitest';
import { createMemberClient, createRuntimeClient } from './runtimeClient';

const url = process.env.RUNTIME_DATABASE_URL!;
const env = {
  DB_POOL_RUNTIME_MAX: '2', DB_POOL_MEMBER_MAX: '1',
  DB_CONNECTION_TIMEOUT_MS: '500', DB_TRANSACTION_MAX_WAIT_MS: '500',
} as NodeJS.ProcessEnv;
const runtime = createRuntimeClient(url, env);
const member = createMemberClient(url, env);

afterAll(async () => {
  await Promise.all([runtime.$disconnect(), member.$disconnect()]);
});

const backend = async (client: typeof runtime) =>
  (await client.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid, pg_sleep(0.1)::text AS s`)[0]!.pid;

describe('límite del pool', () => {
  it('no abre más conexiones que el máximo aunque lleguen muchos pedidos juntos', async () => {
    const pids = await Promise.all(Array.from({ length: 8 }, () => backend(runtime)));
    expect(new Set(pids).size).toBe(2);
    const memberPids = await Promise.all(Array.from({ length: 3 }, () => backend(member)));
    expect(new Set(memberPids).size).toBe(1);
  });

  it('con el pool ocupado una transacción falla a tiempo, no queda colgada; el pool de socios sigue libre', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let busy = 0;
    const holders = [1, 2].map(() =>
      runtime.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1`;
        busy += 1;
        await held;
      }, { timeout: 20_000 }),
    );
    while (busy < 2) await new Promise((r) => setTimeout(r, 20));
    const started = Date.now();
    await expect(runtime.$transaction((tx) => tx.$queryRaw`SELECT 1`)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(5_000);
    await expect(member.$queryRaw`SELECT 1`).resolves.toBeDefined();
    release();
    await Promise.all(holders);
  });
});
