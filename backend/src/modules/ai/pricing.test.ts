import { describe, expect, it } from 'vitest';
import { monthlyCostBudgetMicroUsd } from './limits';
import { costMicroUsd, isKnownModel, PRICES } from './pricing';

describe('costo', () => {
  it('es un entero en millonésimas de dólar, redondeado hacia arriba', () => {
    // deepseek-flash: 1.000.000 tokens de entrada a US$ 0,30 + 1.000.000 de salida a US$ 1,20.
    expect(costMicroUsd('deepseek-flash', { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(1_500_000);
    expect(costMicroUsd('deepseek-flash', { inputTokens: 1, outputTokens: 0 })).toBe(1);
    expect(costMicroUsd('deepseek-flash', { inputTokens: 0, outputTokens: 0 })).toBe(0);
  });

  it('los tokens en caché cuestan menos', () => {
    const full = costMicroUsd('deepseek-flash', { inputTokens: 100_000, outputTokens: 0 });
    const cached = costMicroUsd('deepseek-flash', { inputTokens: 100_000, outputTokens: 0, cachedInputTokens: 90_000 });
    expect(cached).toBeLessThan(full);
    expect(cached).toBe(Math.ceil((10_000 * 300_000 + 90_000 * 6_000) / 1_000_000));
  });

  it('un modelo sin precio se cobra como el más caro', () => {
    expect(isKnownModel('modelo-nuevo')).toBe(false);
    const unknown = costMicroUsd('modelo-nuevo', { inputTokens: 1000, outputTokens: 1000 });
    for (const model of Object.keys(PRICES)) {
      expect(unknown).toBeGreaterThanOrEqual(costMicroUsd(model, { inputTokens: 1000, outputTokens: 1000 }));
    }
  });

  it('el tope mensual de dinero tiene un valor por defecto y respeta la variable', () => {
    expect(monthlyCostBudgetMicroUsd({})).toBe(2_000_000);
    expect(monthlyCostBudgetMicroUsd({ AI_MONTHLY_BUDGET_USD: '0.5' })).toBe(500_000);
    expect(monthlyCostBudgetMicroUsd({ AI_MONTHLY_BUDGET_USD: '0' })).toBe(0);
    expect(monthlyCostBudgetMicroUsd({ AI_MONTHLY_BUDGET_USD: 'mucho' })).toBe(2_000_000);
  });
});
