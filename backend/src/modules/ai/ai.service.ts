import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { z } from 'zod';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { captureError } from '../../infrastructure/observability/sentry';
import { ORGANIZATION_TIME_ZONE } from '../../shared/utils/dates';
import { toJson } from '../audit/audit.service';
import { generateValidated } from './generate';
import { type AiTask, monthlyCostBudgetMicroUsd, monthlyTokenBudget, TASK_LIMITS } from './limits';
import { costMicroUsd } from './pricing';
import type { AiProvider, AiRequest } from './provider';

export type { AiTask } from './limits';

/** Tokens por club y por mes. Alcanzado el tope, se sigue con reglas y a mano. */
export const monthlyBudget = monthlyTokenBudget;

export type AiResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: 'disabled' | 'budget' | 'invalid' | 'error' };

async function usageThisMonth(tx: TenantTransaction, organizationId: string) {
  const [row] = await tx.$queryRaw<{ tokens: bigint; cost: bigint }[]>`
    SELECT COALESCE(SUM(input_tokens + output_tokens), 0)::bigint AS tokens,
           COALESCE(SUM(cost_micro_usd), 0)::bigint AS cost
    FROM ai_calls
    WHERE organization_id = ${organizationId}::uuid
      AND created_at >= date_trunc('month', now() AT TIME ZONE ${ORGANIZATION_TIME_ZONE}) AT TIME ZONE ${ORGANIZATION_TIME_ZONE}`;
  return { tokens: Number(row?.tokens ?? 0), costMicroUsd: Number(row?.cost ?? 0) };
}

/**
 * Llama al proveedor con caché por hash, tope de tamaño, presupuesto mensual de tokens y de
 * dinero, un reintento con la salida inválida y registro de uso. Nunca lanza: sin IA, quien
 * llama sigue con las reglas. El registro no guarda el texto enviado: solo el hash.
 */
export async function runAiTask<T extends z.ZodType>(
  client: PrismaClient,
  provider: AiProvider | null,
  organizationId: string,
  task: AiTask,
  request: AiRequest<T>,
): Promise<AiResult<z.infer<T>>> {
  if (!provider) return { ok: false, reason: 'disabled' };
  const limits = TASK_LIMITS[task];
  const payload = JSON.stringify(request.input);
  if (payload.length > limits.maxInputChars) return { ok: false, reason: 'budget' };
  const inputHash = createHash('sha256')
    .update(JSON.stringify([provider.name, provider.model, request.system, request.input]))
    .digest('hex');

  const { cached, used } = await withTenant(organizationId, async (tx) => ({
    cached: await tx.aiCall.findFirst({
      where: { organizationId, task, inputHash, outcome: 'OK', provider: provider.name }, select: { result: true },
    }),
    used: await usageThisMonth(tx, organizationId),
  }), client);
  const hit = cached && request.schema.safeParse(cached.result);
  if (hit?.success) return { ok: true, value: hit.data };
  if (used.tokens >= monthlyTokenBudget() || used.costMicroUsd >= monthlyCostBudgetMicroUsd()) {
    return { ok: false, reason: 'budget' };
  }

  const started = Date.now();
  const generation = await generateValidated(provider, request, limits);
  if (generation.error) captureError(generation.error, { module: 'ai', clubId: organizationId, requestId: null });
  const { value, outcome } = generation;
  await withTenant(organizationId, (tx) =>
    tx.aiCall.create({
      data: {
        organizationId, task, provider: provider.name, model: provider.model, inputHash, outcome,
        inputTokens: generation.inputTokens, outputTokens: generation.outputTokens, attempts: generation.attempts,
        costMicroUsd: costMicroUsd(provider.model, generation),
        latencyMs: Date.now() - started,
        ...(value === null || request.cacheResult === false ? {} : { result: toJson(value) }),
      },
    }), client);
  return value === null ? { ok: false, reason: outcome === 'INVALID' ? 'invalid' : 'error' } : { ok: true, value };
}

/** Las métricas del doc 09, para saber si la IA sirve o no. */
export async function aiMetrics(tx: TenantTransaction, organizationId: string) {
  const tasks = await tx.$queryRaw<
    { task: string; provider: string; model: string; calls: number; tokens: bigint; cost_micro_usd: bigint; p95_ms: number; invalid: number; errors: number }[]
  >`SELECT task, provider, model, count(*)::int AS calls, SUM(input_tokens + output_tokens)::bigint AS tokens,
           SUM(cost_micro_usd)::bigint AS cost_micro_usd,
           (percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms))::int AS p95_ms,
           (count(*) FILTER (WHERE outcome = 'INVALID'))::int AS invalid,
           (count(*) FILTER (WHERE outcome = 'ERROR'))::int AS errors
    FROM ai_calls WHERE organization_id = ${organizationId}::uuid GROUP BY task, provider, model ORDER BY task, provider, model`;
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
  const used = await usageThisMonth(tx, organizationId);
  return {
    tokensThisMonth: used.tokens, monthlyBudget: monthlyTokenBudget(),
    costMicroUsdThisMonth: used.costMicroUsd, monthlyCostBudgetMicroUsd: monthlyCostBudgetMicroUsd(),
    tasks, transfers, imports,
  };
}
