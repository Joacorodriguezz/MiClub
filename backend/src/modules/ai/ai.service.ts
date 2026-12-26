import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { z } from 'zod';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { ORGANIZATION_TIME_ZONE } from '../../shared/utils/dates';
import { captureError } from '../../infrastructure/observability/sentry';
import { toJson } from '../audit/audit.service';
import type { AiProvider, AiRequest } from './provider';

export type AiTask = 'import-plan' | 'transfer-ranking';

/** Tokens por club y por mes. Alcanzado el tope, se sigue con reglas y a mano. */
export function monthlyBudget(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.AI_MONTHLY_TOKEN_BUDGET ?? 500_000);
  return Number.isFinite(value) && value >= 0 ? value : 500_000;
}

export type AiResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: 'disabled' | 'budget' | 'invalid' | 'error' };

async function tokensThisMonth(tx: TenantTransaction, organizationId: string): Promise<number> {
  const [row] = await tx.$queryRaw<{ tokens: bigint }[]>`
    SELECT COALESCE(SUM(input_tokens + output_tokens), 0)::bigint AS tokens FROM ai_calls
    WHERE organization_id = ${organizationId}::uuid
      AND created_at >= date_trunc('month', now() AT TIME ZONE ${ORGANIZATION_TIME_ZONE}) AT TIME ZONE ${ORGANIZATION_TIME_ZONE}`;
  return Number(row?.tokens ?? 0);
}

/**
 * Llama al proveedor con caché por hash, presupuesto mensual y registro de uso. Nunca
 * lanza: sin IA, quien llama sigue con las reglas.
 */
export async function runAiTask<T extends z.ZodType>(
  client: PrismaClient,
  provider: AiProvider | null,
  organizationId: string,
  task: AiTask,
  request: AiRequest<T>,
): Promise<AiResult<z.infer<T>>> {
  if (!provider) return { ok: false, reason: 'disabled' };
  const inputHash = createHash('sha256')
    .update(JSON.stringify([provider.model, request.system, request.input]))
    .digest('hex');

  const { cached, used } = await withTenant(organizationId, async (tx) => ({
    cached: await tx.aiCall.findFirst({
      where: { organizationId, task, inputHash, outcome: 'OK' }, select: { result: true },
    }),
    used: await tokensThisMonth(tx, organizationId),
  }), client);
  const hit = cached && request.schema.safeParse(cached.result);
  if (hit?.success) return { ok: true, value: hit.data };
  if (used >= monthlyBudget()) return { ok: false, reason: 'budget' };

  const started = Date.now();
  let outcome: 'OK' | 'INVALID' | 'ERROR' = 'ERROR';
  let value: z.infer<T> | null = null;
  let usage = { inputTokens: 0, outputTokens: 0 };
  try {
    const response = await provider.generate(request);
    usage = { inputTokens: response.inputTokens, outputTokens: response.outputTokens };
    value = response.value;
    outcome = value === null ? 'INVALID' : 'OK';
  } catch (error) {
    captureError(error, { module: 'ai', clubId: organizationId, requestId: null });
  }
  await withTenant(organizationId, (tx) =>
    tx.aiCall.create({
      data: {
        organizationId, task, model: provider.model, inputHash, outcome, ...usage, latencyMs: Date.now() - started,
        ...(value === null ? {} : { result: toJson(value) }),
      },
    }), client);
  return value === null ? { ok: false, reason: outcome === 'INVALID' ? 'invalid' : 'error' } : { ok: true, value };
}

/** Las métricas del doc 09, para saber si la IA sirve o no. */
export async function aiMetrics(tx: TenantTransaction, organizationId: string) {
  const tasks = await tx.$queryRaw<
    { task: string; calls: number; tokens: bigint; p95_ms: number; invalid: number; errors: number }[]
  >`SELECT task, count(*)::int AS calls, SUM(input_tokens + output_tokens)::bigint AS tokens,
           (percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms))::int AS p95_ms,
           (count(*) FILTER (WHERE outcome = 'INVALID'))::int AS invalid,
           (count(*) FILTER (WHERE outcome = 'ERROR'))::int AS errors
    FROM ai_calls WHERE organization_id = ${organizationId}::uuid GROUP BY task ORDER BY task`;
  const [transfers] = await tx.$queryRaw<{ accepted: number; corrected: number; discarded: number; manual: number }[]>`
    SELECT (count(*) FILTER (WHERE t.status = 'CONFIRMED' AND t.suggestion->>'accountId' = p.account_id::text))::int AS accepted,
           (count(*) FILTER (WHERE t.status = 'CONFIRMED' AND t.suggestion->>'accountId' <> p.account_id::text))::int AS corrected,
           (count(*) FILTER (WHERE t.status = 'DISCARDED' AND t.suggestion->>'accountId' IS NOT NULL))::int AS discarded,
           (count(*) FILTER (WHERE t.status = 'CONFIRMED' AND t.suggestion->>'accountId' IS NULL))::int AS manual
    FROM transfers t LEFT JOIN payments p ON p.organization_id = t.organization_id AND p.id = t.payment_id
    WHERE t.organization_id = ${organizationId}::uuid`;
  const imports = await tx.$queryRaw<{ plan_source: string; imports: number; corrected: number }[]>`
    SELECT plan_source, count(*)::int AS imports,
           COALESCE(SUM((report->>'correctedColumns')::int), 0)::int AS corrected
    FROM import_batches WHERE organization_id = ${organizationId}::uuid AND status = 'CONFIRMED'
    GROUP BY plan_source ORDER BY plan_source`;
  return { tokensThisMonth: await tokensThisMonth(tx, organizationId), monthlyBudget: monthlyBudget(), tasks, transfers, imports };
}
