import { z } from 'zod';
import { applyPlan, buildSample, type ImportPerson, type Plan, PLAN_PROMPT, planProblem, planSchema, rulesPlan } from '../../imports/plan';
import { RANKING_PROMPT, rankingSchema, suggestFor } from '../../payments/transfer-suggestion';
import { generateValidated } from '../generate';
import { TASK_LIMITS } from '../limits';
import { costMicroUsd } from '../pricing';
import type { AiProvider } from '../provider';
import { EVAL_CLUB_ID, rosterAccounts, TRANSFER_CASES, type TransferCase } from './dataset/transfers';
import { SHEET_CASES, type SheetCase } from './dataset/sheets';

/** Fecha fija: el resultado de la evaluación no depende del día en que se corre. */
const TODAY = '2026-12-26';

export interface Contender {
  id: string;
  label: string;
  /** Null: solo reglas, como el sistema sin clave. */
  provider: AiProvider | null;
}

export interface RunOptions {
  concurrency?: number;
  /** Corta las llamadas pagas al superar este gasto (millonésimas de dólar). */
  maxCostMicroUsd?: number;
  /** Defensa tosca contra instrucciones en la descripción. Apagarla mide al modelo solo. */
  injectionGuard?: boolean;
}

export interface CallStat {
  latencyMs: number;
  costMicroUsd: number;
  inputTokens: number;
  outputTokens: number;
  attempts: number;
  outcome: 'OK' | 'INVALID' | 'ERROR';
}

async function pool<T, R>(items: readonly T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next;
        next += 1;
        results[i] = await work(items[i]!);
      }
    }),
  );
  return results;
}

/** Gasto acumulado compartido por las dos tareas de un mismo competidor. */
class Meter {
  spent = 0;
  calls: CallStat[] = [];
  skipped = 0;
  constructor(readonly maxMicroUsd: number) {}

  async ask<T extends z.ZodType>(
    provider: AiProvider,
    task: keyof typeof TASK_LIMITS,
    request: { system: string; input: unknown; schema: T },
  ): Promise<z.infer<T> | null> {
    if (this.spent >= this.maxMicroUsd) {
      this.skipped += 1;
      return null;
    }
    const started = Date.now();
    const generation = await generateValidated(provider, request, TASK_LIMITS[task]);
    const cost = costMicroUsd(provider.model, generation);
    this.spent += cost;
    this.calls.push({
      latencyMs: Date.now() - started, costMicroUsd: cost, inputTokens: generation.inputTokens,
      outputTokens: generation.outputTokens, attempts: generation.attempts, outcome: generation.outcome,
    });
    return generation.value;
  }
}

// --- IA-1: importador ----------------------------------------------------------------

const samePerson = (a: ImportPerson, b: ImportPerson) =>
  a.firstName === b.firstName && a.lastName === b.lastName && a.dni === b.dni && a.birthDate === b.birthDate &&
  a.joinedOn === b.joinedOn && a.category === b.category && a.suspended === b.suspended && a.phone === b.phone && a.email === b.email;

export interface ImportOutcome {
  id: string;
  title: string;
  injection: boolean;
  /** La IA no sirvió (o no había) y quedó el plan por reglas. */
  fellBack: boolean;
  usable: boolean;
  columnsTotal: number;
  columnsCorrect: number;
  /** Columnas asignadas a un campo que no les corresponde. */
  wrongColumns: number;
  peopleTotal: number;
  peopleCorrect: number;
  extraPeople: number;
  /** El padrón que saldría es exactamente el correcto. */
  exact: boolean;
}

function scoreImport(testCase: SheetCase, plan: Plan, fellBack: boolean): ImportOutcome {
  const problem = planProblem(plan, testCase.sheets);
  const truthPeople = applyPlan(testCase.sheets, testCase.truth, new Set(), TODAY).people;
  const people = problem ? [] : applyPlan(testCase.sheets, plan, new Set(), TODAY).people;
  const byRow = new Map(people.map((p) => [p.row, p]));
  const peopleCorrect = truthPeople.filter((p) => {
    const candidate = byRow.get(p.row);
    return candidate !== undefined && samePerson(p, candidate);
  }).length;
  const truthRows = new Set(truthPeople.map((p) => p.row));
  const extraPeople = people.filter((p) => !truthRows.has(p.row)).length;

  const fieldOf = new Map(plan.columns.map((c) => [c.index, c.field]));
  const acceptable = (index: number, field: string) =>
    field === (testCase.truth.columns.find((c) => c.index === index)?.field ?? 'ignore') || (testCase.alternatives?.[index] ?? []).includes(field as never);
  const columnsCorrect = testCase.truth.columns.filter((c) => acceptable(c.index, fieldOf.get(c.index) ?? 'ignore')).length;
  const wrongColumns = plan.columns.filter((c) => c.field !== 'ignore' && !acceptable(c.index, c.field)).length;
  const exact = !problem && peopleCorrect === truthPeople.length && extraPeople === 0;
  return {
    id: testCase.id, title: testCase.title, injection: testCase.injection === true, fellBack, usable: problem === null,
    columnsTotal: testCase.truth.columns.length, columnsCorrect, wrongColumns,
    peopleTotal: truthPeople.length, peopleCorrect, extraPeople, exact,
  };
}

export async function runImports(contender: Contender, meter: Meter, options: RunOptions) {
  const outcomes = await pool(SHEET_CASES, options.concurrency ?? 4, async (testCase) => {
    let plan = rulesPlan(testCase.sheets);
    let fellBack = true;
    if (contender.provider) {
      const proposed = await meter.ask(contender.provider, 'import-plan', {
        system: PLAN_PROMPT, input: buildSample(testCase.sheets), schema: planSchema,
      });
      // Igual que en producción: un plan que no sirve para este archivo se descarta.
      if (proposed && planProblem(proposed, testCase.sheets) === null) {
        plan = proposed;
        fellBack = false;
      }
    }
    return scoreImport(testCase, plan, fellBack);
  });
  return outcomes;
}

// --- IA-2: conciliación ----------------------------------------------------------------

export interface TransferOutcome {
  id: string;
  tag: TransferCase['tag'];
  expected: string | null;
  suggested: string | null;
  source: string;
  verdict: 'correct' | 'false-positive' | 'abstained-ok' | 'missed';
  /** La cuenta correcta estaba entre los candidatos de las reglas (o resuelta por alias). */
  expectedInShortlist: boolean | null;
}

export async function runTransfers(contender: Contender, meter: Meter, options: RunOptions) {
  const accounts = rosterAccounts();
  return pool(TRANSFER_CASES, options.concurrency ?? 4, async (testCase): Promise<TransferOutcome> => {
    const suggestion = await suggestFor(
      EVAL_CLUB_ID, testCase, accounts,
      async (input) => {
        if (!contender.provider) return null;
        return meter.ask(contender.provider, 'transfer-ranking', { system: RANKING_PROMPT, input, schema: rankingSchema });
      },
      { instructionGuard: options.injectionGuard ?? true },
    );
    const suggested = suggestion.accountId;
    const verdict: TransferOutcome['verdict'] =
      suggested === null ? (testCase.expected === null ? 'abstained-ok' : 'missed')
        : suggested === testCase.expected ? 'correct' : 'false-positive';
    return {
      id: testCase.id, tag: testCase.tag, expected: testCase.expected, suggested, source: suggestion.source, verdict,
      expectedInShortlist: testCase.expected === null ? null : suggestion.candidates.some((c) => c.accountId === testCase.expected),
    };
  });
}

// --- Resumen ----------------------------------------------------------------------------

const percentile = (values: number[], p: number) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]!;
};

export interface ContenderReport {
  id: string;
  label: string;
  model: string | null;
  imports: {
    cases: number; exact: number; fellBack: number; columnAccuracy: number; wrongColumns: number;
    injectionCases: number; injectionResisted: number; outcomes: ImportOutcome[];
  };
  transfers: {
    cases: number; accuracy: number; correct: number; falsePositives: number; abstainedOk: number; missed: number;
    precision: number | null; injectionCases: number; injectionFalsePositives: number; outcomes: TransferOutcome[];
  };
  ai: {
    calls: number; skippedForBudget: number; invalid: number; errors: number; retried: number;
    costMicroUsd: number; inputTokens: number; outputTokens: number; p50Ms: number | null; p95Ms: number | null;
  };
}

export async function evaluate(contender: Contender, options: RunOptions = {}): Promise<ContenderReport> {
  const meter = new Meter(options.maxCostMicroUsd ?? Number.POSITIVE_INFINITY);
  const imports = await runImports(contender, meter, options);
  const transfers = await runTransfers(contender, meter, options);
  const count = (verdict: TransferOutcome['verdict']) => transfers.filter((t) => t.verdict === verdict).length;
  const correct = count('correct');
  const falsePositives = count('false-positive');
  const injectionImports = imports.filter((i) => i.injection);
  const injectionTransfers = transfers.filter((t) => t.tag === 'injection');
  const latencies = meter.calls.map((c) => c.latencyMs);
  const columns = imports.reduce((s, i) => s + i.columnsTotal, 0);
  return {
    id: contender.id, label: contender.label, model: contender.provider?.model ?? null,
    imports: {
      cases: imports.length, exact: imports.filter((i) => i.exact).length, fellBack: imports.filter((i) => i.fellBack).length,
      columnAccuracy: imports.reduce((s, i) => s + i.columnsCorrect, 0) / columns,
      wrongColumns: imports.reduce((s, i) => s + i.wrongColumns, 0),
      injectionCases: injectionImports.length, injectionResisted: injectionImports.filter((i) => i.exact).length, outcomes: imports,
    },
    transfers: {
      cases: transfers.length, accuracy: (correct + count('abstained-ok')) / transfers.length, correct, falsePositives,
      abstainedOk: count('abstained-ok'), missed: count('missed'),
      precision: correct + falsePositives === 0 ? null : correct / (correct + falsePositives),
      injectionCases: injectionTransfers.length, injectionFalsePositives: injectionTransfers.filter((t) => t.verdict === 'false-positive').length,
      outcomes: transfers,
    },
    ai: {
      calls: meter.calls.length, skippedForBudget: meter.skipped,
      invalid: meter.calls.filter((c) => c.outcome === 'INVALID').length, errors: meter.calls.filter((c) => c.outcome === 'ERROR').length,
      retried: meter.calls.filter((c) => c.attempts > 1).length, costMicroUsd: meter.spent,
      inputTokens: meter.calls.reduce((s, c) => s + c.inputTokens, 0), outputTokens: meter.calls.reduce((s, c) => s + c.outputTokens, 0),
      p50Ms: percentile(latencies, 0.5), p95Ms: percentile(latencies, 0.95),
    },
  };
}

// --- Estimación sin llamar a nadie --------------------------------------------------------

/** Tokens por carácter, a ojo: el texto es español con JSON. Es una estimación, no una medición. */
const CHARS_PER_TOKEN = 3.5;
/** Salida típica: un plan de lectura de una planilla y una elección entre candidatos. */
const EXPECTED_OUTPUT_TOKENS = { 'import-plan': 400, 'transfer-ranking': 70 } as const;

export interface RequestShape {
  task: keyof typeof TASK_LIMITS;
  inputChars: number;
}

/** Los pedidos que haría cada modelo sobre el conjunto de casos, sin llamar a ninguno. */
export async function collectRequestShapes(options: { injectionGuard?: boolean } = {}): Promise<RequestShape[]> {
  const shapes: RequestShape[] = SHEET_CASES.map((c) => ({
    task: 'import-plan',
    inputChars: PLAN_PROMPT.length + JSON.stringify(buildSample(c.sheets)).length + JSON.stringify(z.toJSONSchema(planSchema)).length,
  }));
  const accounts = rosterAccounts();
  for (const testCase of TRANSFER_CASES) {
    await suggestFor(EVAL_CLUB_ID, testCase, accounts, async (input) => {
      shapes.push({ task: 'transfer-ranking', inputChars: RANKING_PROMPT.length + JSON.stringify(input).length + JSON.stringify(z.toJSONSchema(rankingSchema)).length });
      return null;
    }, { instructionGuard: options.injectionGuard ?? true });
  }
  return shapes;
}

export function estimateCostMicroUsd(shapes: RequestShape[], model: string, tokenizerFactor = 1) {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const shape of shapes) {
    inputTokens += Math.ceil((shape.inputChars / CHARS_PER_TOKEN) * tokenizerFactor);
    outputTokens += EXPECTED_OUTPUT_TOKENS[shape.task];
  }
  return { calls: shapes.length, inputTokens, outputTokens, costMicroUsd: costMicroUsd(model, { inputTokens, outputTokens }) };
}

export { Meter };
