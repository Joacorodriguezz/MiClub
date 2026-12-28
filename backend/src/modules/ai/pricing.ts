/**
 * Precios en millonésimas de dólar por millón de tokens (enteros). Fuentes, consultadas el
 * 2026-12-26:
 * - DeepSeek: https://api-docs.deepseek.com/quick_start/pricing (tarifa en horario pico, la
 *   más cara: el presupuesto se calcula del lado conservador).
 * - Claude: https://platform.claude.com/docs/en/about-claude/pricing
 * Revisar al cambiar de modelo: un modelo que no figura se cobra como el más caro de la tabla.
 */
export interface Price {
  input: number;
  cachedInput: number;
  output: number;
}

export const PRICES: Record<string, Price> = {
  'deepseek-flash': { input: 300_000, cachedInput: 6_000, output: 1_200_000 },
  // Nombre viejo: DeepSeek lo atiende con el modelo flash y lo cobra igual.
  'deepseek-v4-flash': { input: 300_000, cachedInput: 6_000, output: 1_200_000 },
  'deepseek-v4-pro': { input: 1_320_000, cachedInput: 44_000, output: 3_960_000 },
  'claude-haiku-5-5': { input: 100_000, cachedInput: 10_000, output: 500_000 },
  'claude-sonnet-5-5': { input: 2_000_000, cachedInput: 100_000, output: 10_000_000 },
  'claude-sonnet-5-6': { input: 2_000_000, cachedInput: 100_000, output: 10_000_000 },
  'claude-opus-5-5': { input: 4_000_000, cachedInput: 200_000, output: 20_000_000 },
  'claude-opus-5-6': { input: 4_000_000, cachedInput: 200_000, output: 20_000_000 },
  'claude-fable-5-2': { input: 8_000_000, cachedInput: 200_000, output: 40_000_000 },
};

const MOST_EXPENSIVE: Price = { input: 8_000_000, cachedInput: 200_000, output: 40_000_000 };

export function isKnownModel(model: string): boolean {
  return model in PRICES;
}

export function priceOf(model: string): Price {
  return PRICES[model] ?? MOST_EXPENSIVE;
}

/** Costo entero en millonésimas de dólar, redondeado hacia arriba. */
export function costMicroUsd(
  model: string,
  usage: { inputTokens: number; outputTokens: number; cachedInputTokens?: number },
): number {
  const price = priceOf(model);
  const cached = Math.min(usage.cachedInputTokens ?? 0, usage.inputTokens);
  const total = (usage.inputTokens - cached) * price.input + cached * price.cachedInput + usage.outputTokens * price.output;
  return Math.ceil(total / 1_000_000);
}
