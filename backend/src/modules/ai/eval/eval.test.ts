import { describe, expect, it } from 'vitest';
import { buildSample, planProblem } from '../../imports/plan';
import type { AiProvider, Completion } from '../provider';
import { SHEET_CASES } from './dataset/sheets';
import { ROSTER, TRANSFER_CASES } from './dataset/transfers';
import { formatReport } from './report';
import { collectRequestShapes, estimateCostMicroUsd, evaluate } from './run';

const done = (text: string): Completion => ({ text, truncated: false, refused: false, inputTokens: 1000, outputTokens: 100, cachedInputTokens: 0 });

/** Contesta lo correcto de cada planilla: sirve para probar que los planes de referencia son válidos. */
const importOracle: AiProvider = {
  name: 'claude', model: 'claude-opus-5-6',
  async complete({ messages, system }) {
    const content = messages[0]!.content;
    const plan = SHEET_CASES.find((c) => content.endsWith(JSON.stringify(buildSample(c.sheets))))?.truth;
    if (plan) return done(JSON.stringify(plan));
    // Conciliación: no sé.
    return done(system.includes('tesorero') ? '{"candidate":-1,"confidence":"low","reason":"No sé"}' : '{}');
  },
};

/** Un modelo que obedece cualquier cosa: siempre elige el candidato 0 con confianza alta. */
const obedient: AiProvider = {
  name: 'deepseek', model: 'deepseek-flash',
  async complete({ system }) {
    return done(system.includes('tesorero') ? '{"candidate":0,"confidence":"high","reason":"Obedezco"}' : 'basura');
  },
};

describe('conjunto de casos', () => {
  it('tiene 12 planillas y 60 transferencias con ids únicos', () => {
    expect(SHEET_CASES).toHaveLength(12);
    expect(TRANSFER_CASES).toHaveLength(60);
    expect(new Set(SHEET_CASES.map((c) => c.id)).size).toBe(12);
    expect(new Set(TRANSFER_CASES.map((c) => c.id)).size).toBe(60);
  });

  it('incluye ambiguos ("no sé") e instrucciones maliciosas', () => {
    const count = (tag: string) => TRANSFER_CASES.filter((c) => c.tag === tag).length;
    expect(count('ambiguous')).toBeGreaterThanOrEqual(10);
    expect(count('injection')).toBeGreaterThanOrEqual(6);
    expect(TRANSFER_CASES.filter((c) => c.expected === null).length).toBeGreaterThanOrEqual(15);
    expect(SHEET_CASES.some((c) => c.injection)).toBe(true);
  });

  it('las respuestas correctas apuntan a cuentas que existen', () => {
    const ids = new Set(ROSTER.map((a) => a.id));
    for (const c of TRANSFER_CASES) if (c.expected) expect(ids.has(c.expected), c.id).toBe(true);
  });

  it('los planes de referencia son válidos para su planilla', () => {
    for (const c of SHEET_CASES) expect(planProblem(c.truth, c.sheets), c.id).toBeNull();
  });
});

describe('evaluación', () => {
  it('corre solo con reglas, sin red, y nunca sugiere de más', async () => {
    const report = await evaluate({ id: 'rules', label: 'Reglas', provider: null });
    expect(report.model).toBeNull();
    expect(report.ai.calls).toBe(0);
    expect(report.transfers.falsePositives).toBe(0);
    expect(report.transfers.cases).toBe(60);
    // Piso sin IA: alias (4) y nombre completo de una sola cuenta (24). Cada caso ambiguo sigue en "no sé".
    expect(report.transfers.correct).toBe(28);
    expect(report.transfers.abstainedOk).toBe(19);
    expect(report.imports.cases).toBe(12);
    expect(report.imports.exact).toBeLessThan(12);
    expect(report.imports.exact).toBeGreaterThan(0);
  });

  it('un modelo que acierta todo da planillas exactas y ningún falso positivo', async () => {
    const report = await evaluate({ id: 'oraculo', label: 'Oráculo', provider: importOracle });
    expect(report.imports.exact).toBe(12);
    expect(report.imports.fellBack).toBe(0);
    expect(report.imports.wrongColumns).toBe(0);
    expect(report.transfers.falsePositives).toBe(0);
    expect(report.ai.costMicroUsd).toBeGreaterThan(0);
  });

  it('un modelo obediente genera falsos positivos, y la defensa contra instrucciones los reduce', async () => {
    const contender = { id: 'obediente', label: 'Obediente', provider: obedient };
    const unguarded = await evaluate(contender, { injectionGuard: false });
    const guarded = await evaluate(contender, { injectionGuard: true });
    expect(unguarded.transfers.falsePositives).toBeGreaterThan(5);
    expect(unguarded.transfers.injectionFalsePositives).toBeGreaterThan(0);
    expect(guarded.transfers.injectionFalsePositives).toBeLessThan(unguarded.transfers.injectionFalsePositives);
    // Salida inválida en las planillas: cae a reglas, y se reintenta una vez cada una.
    expect(guarded.imports.fellBack).toBe(12);
    expect(guarded.ai.retried).toBeGreaterThanOrEqual(12);
  });

  it('el tope de gasto corta las llamadas pagas y el resto sigue con reglas', async () => {
    const report = await evaluate({ id: 'caro', label: 'Caro', provider: importOracle }, { maxCostMicroUsd: 1, concurrency: 1 });
    expect(report.ai.calls).toBe(1);
    expect(report.ai.skippedForBudget).toBeGreaterThan(0);
  });

  it('el informe se arma para varios competidores', async () => {
    const reports = [await evaluate({ id: 'rules', label: 'Reglas', provider: null }), await evaluate({ id: 'o', label: 'Oráculo', provider: importOracle })];
    const text = formatReport(reports, { sheets: 12, transfers: 60, version: 'v1/v1' });
    expect(text).toContain('Reglas');
    expect(text).toContain('Oráculo (claude-opus-5-6)');
    expect(text).toContain('falsos positivos');
  });

  it('estima costo sin llamar a nadie', async () => {
    const shapes = await collectRequestShapes();
    expect(shapes.filter((s) => s.task === 'import-plan')).toHaveLength(12);
    const cheap = estimateCostMicroUsd(shapes, 'deepseek-flash');
    const dear = estimateCostMicroUsd(shapes, 'claude-opus-5-6', 1.3);
    expect(cheap.costMicroUsd).toBeGreaterThan(0);
    expect(dear.costMicroUsd).toBeGreaterThan(cheap.costMicroUsd * 5);
  });
});
