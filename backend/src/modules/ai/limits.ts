export type AiTask = 'import-plan' | 'transfer-ranking';

/** Topes por llamada. Un plan de lectura o una elección entre 5 cuentas son respuestas cortas. */
export const TASK_LIMITS: Record<AiTask, { maxOutputTokens: number; maxInputChars: number }> = {
  'import-plan': { maxOutputTokens: 4_000, maxInputChars: 60_000 },
  'transfer-ranking': { maxOutputTokens: 500, maxInputChars: 8_000 },
};

/** Tiempo máximo de cada intento contra el proveedor. */
export const REQUEST_TIMEOUT_MS = 60_000;

/** Tokens por club y por mes. Alcanzado el tope, se sigue con reglas y a mano. */
export function monthlyTokenBudget(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.AI_MONTHLY_TOKEN_BUDGET ?? 500_000);
  return Number.isFinite(value) && value >= 0 ? value : 500_000;
}

/** Gasto por club y por mes, en millonésimas de dólar (entero). `AI_MONTHLY_BUDGET_USD`, por defecto 2. */
export function monthlyCostBudgetMicroUsd(env: NodeJS.ProcessEnv = process.env): number {
  const usd = Number(env.AI_MONTHLY_BUDGET_USD ?? 2);
  return Number.isFinite(usd) && usd >= 0 ? Math.round(usd * 1_000_000) : 2_000_000;
}
