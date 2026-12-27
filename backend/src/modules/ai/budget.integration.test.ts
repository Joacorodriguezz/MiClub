import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { withTenant } from '../../infrastructure/database/tenant';
import { adminClient, deleteOrganizations, runtimeClient } from '../../testing/helpers';
import { runAiTask } from './ai.service';
import type { AiProvider } from './provider';

/** El presupuesto del club bajo pedidos simultáneos. El proveedor es inventado: no sale ningún pedido. */
const db = adminClient();
const runtime = runtimeClient();
const schema = z.object({ ok: z.boolean() });
const BUDGET = 12_000;

beforeAll(() => {
  process.env.AI_MONTHLY_TOKEN_BUDGET = String(BUDGET);
});

const orgs: string[] = [];
async function newClub(): Promise<string> {
  const id = randomUUID();
  await db.organization.create({ data: { id, name: 'IA', slug: `ia-${id.slice(0, 8)}` } });
  orgs.push(id);
  return id;
}

afterAll(async () => {
  delete process.env.AI_MONTHLY_TOKEN_BUDGET;
  await deleteOrganizations(db, orgs);
  await Promise.all([db.$disconnect(), runtime.$disconnect()]);
});

function fakeProvider(behaviour: 'ok' | 'error' = 'ok') {
  const state = { calls: 0 };
  const provider: AiProvider = {
    name: 'claude',
    model: 'claude-haiku-5-5',
    async complete() {
      state.calls += 1;
      await new Promise((r) => setTimeout(r, 300));
      if (behaviour === 'error') throw new Error('sin red');
      return { text: '{"ok":true}', truncated: false, refused: false, inputTokens: 3_000, outputTokens: 500, cachedInputTokens: 0 };
    },
  };
  return { provider, state };
}

const ask = (org: string, provider: AiProvider) =>
  runAiTask(runtime, provider, org, 'transfer-ranking', { system: 'Elegí.', input: { n: randomUUID() }, schema });

const spent = async (org: string) => {
  const rows = await db.aiCall.findMany({ where: { organizationId: org } });
  return rows.reduce((sum, r) => sum + r.inputTokens + r.outputTokens, 0);
};
const pending = async (org: string) =>
  (await db.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM ai_reservations WHERE organization_id = ${org}::uuid AND released_at IS NULL`)[0]!.n;

describe('presupuesto de IA con trabajos simultáneos', () => {
  it('no se excede aunque entren muchos a la vez', async () => {
    const org = await newClub();
    const { provider, state } = fakeProvider();
    const results = await Promise.all(Array.from({ length: 8 }, () => ask(org, provider)));
    expect(await spent(org)).toBeLessThanOrEqual(BUDGET);
    expect(state.calls).toBeGreaterThan(0);
    expect(state.calls).toBeLessThan(8);
    expect(results.filter((r) => !r.ok && r.reason === 'budget')).toHaveLength(8 - state.calls);
    expect(await pending(org)).toBe(0);
  });

  it('al terminar se descuenta lo gastado de verdad y la reserva se libera', async () => {
    const org = await newClub();
    const { provider, state } = fakeProvider();
    // De a uno: cada llamada gasta 3.500 (menos que lo reservado) y libera el resto.
    const results = [await ask(org, provider), await ask(org, provider), await ask(org, provider)];
    expect(results.every((r) => r.ok)).toBe(true);
    expect(state.calls).toBe(3);
    expect(await pending(org)).toBe(0);
    expect(await spent(org)).toBe(10_500);
  });

  it('si el proveedor falla, la reserva no queda comiendo presupuesto', async () => {
    const org = await newClub();
    const broken = fakeProvider('error');
    for (let i = 0; i < 5; i += 1) expect(await ask(org, broken.provider)).toMatchObject({ ok: false, reason: 'error' });
    expect(broken.state.calls).toBe(5);
    expect(await pending(org)).toBe(0);
    expect((await ask(org, fakeProvider().provider)).ok).toBe(true);
  });

  it('una reserva de un proceso que murió vence y no bloquea para siempre', async () => {
    const org = await newClub();
    await db.$executeRaw`
      INSERT INTO ai_reservations (organization_id, task, tokens, cost_micro_usd, created_at)
      VALUES (${org}::uuid, 'transfer-ranking', ${BUDGET}, 0, now() - interval '1 hour')`;
    expect((await ask(org, fakeProvider().provider)).ok).toBe(true);
  });

  it('las reservas de un club no se ven ni se tocan desde otro', async () => {
    const [a, b] = [await newClub(), await newClub()];
    await db.$executeRaw`
      INSERT INTO ai_reservations (organization_id, task, tokens, cost_micro_usd) VALUES (${a}::uuid, 'transfer-ranking', ${BUDGET}, 0)`;
    expect((await ask(b, fakeProvider().provider)).ok).toBe(true);
    const seen = await withTenant(b, (tx) => tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM ai_reservations WHERE organization_id = ${a}::uuid`, runtime);
    expect(seen[0]!.n).toBe(0);
    expect(await withTenant(b, (tx) => tx.$executeRaw`UPDATE ai_reservations SET released_at = now() WHERE organization_id = ${a}::uuid`, runtime)).toBe(0);
    await expect(withTenant(a, (tx) => tx.$executeRaw`DELETE FROM ai_reservations`, runtime)).rejects.toThrow(/permission denied/);
    await expect(withTenant(a, (tx) => tx.$executeRaw`UPDATE ai_reservations SET tokens = 0`, runtime)).rejects.toThrow(/permission denied/);
    await expect(withTenant(b, (tx) => tx.$executeRaw`
      INSERT INTO ai_reservations (organization_id, task, tokens, cost_micro_usd) VALUES (${a}::uuid, 'x', 1, 1)`, runtime)).rejects.toThrow(/row-level security/);
  });
});
