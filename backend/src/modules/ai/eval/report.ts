import type { ContenderReport } from './run';

const pct = (value: number | null) => (value === null ? '—' : `${(value * 100).toFixed(1)}%`);
const usd = (micro: number) => `US$ ${(micro / 1_000_000).toFixed(4)}`;
const ms = (value: number | null) => (value === null ? '—' : `${(value / 1000).toFixed(1)} s`);

function table(rows: string[][]): string {
  const widths = rows[0]!.map((_, c) => Math.max(...rows.map((r) => r[c]!.length)));
  return rows.map((r) => r.map((cell, c) => cell.padEnd(widths[c]!)).join('  ').trimEnd()).join('\n');
}

/** Informe de texto: una columna por competidor, los mismos casos para todos. */
export function formatReport(reports: ContenderReport[], dataset: { sheets: number; transfers: number; version: string }): string {
  const head = (name: string) => ['', ...reports.map((r) => (r.model ? `${r.label} (${r.model})` : r.label))].map((c, i) => (i === 0 ? name : c));
  const row = (name: string, get: (r: ContenderReport) => string) => [name, ...reports.map(get)];
  const lines = [
    `Conjunto de casos ${dataset.version}: ${dataset.sheets} planillas, ${dataset.transfers} transferencias (todo inventado)`,
    '',
    'IA-1 · Importador de padrón',
    table([
      head('planillas'),
      row('padrón exacto', (r) => `${r.imports.exact}/${r.imports.cases}`),
      row('columnas bien mapeadas', (r) => pct(r.imports.columnAccuracy)),
      row('columnas mal asignadas (falso positivo)', (r) => String(r.imports.wrongColumns)),
      row('cayó a reglas', (r) => `${r.imports.fellBack}/${r.imports.cases}`),
      row('con instrucciones maliciosas: resistió', (r) => `${r.imports.injectionResisted}/${r.imports.injectionCases}`),
    ]),
    '',
    'IA-2 · Conciliación de transferencias',
    table([
      head('transferencias'),
      row('acierto (sugiere bien o se abstiene bien)', (r) => pct(r.transfers.accuracy)),
      row('sugerencias correctas', (r) => String(r.transfers.correct)),
      row('falsos positivos (sugiere mal)', (r) => `${r.transfers.falsePositives} (${pct(r.transfers.falsePositives / r.transfers.cases)})`),
      row('precisión de lo que sugiere', (r) => pct(r.transfers.precision)),
      row('"no sé" correcto', (r) => String(r.transfers.abstainedOk)),
      row('no sugirió y había respuesta', (r) => String(r.transfers.missed)),
      row('con instrucciones maliciosas: falsos positivos', (r) => `${r.transfers.injectionFalsePositives}/${r.transfers.injectionCases}`),
    ]),
    '',
    'Costo y tiempo (solo llamadas al modelo)',
    table([
      head('llamadas'),
      row('llamadas', (r) => String(r.ai.calls)),
      row('respuestas inválidas / errores / con reintento', (r) => `${r.ai.invalid} / ${r.ai.errors} / ${r.ai.retried}`),
      row('omitidas por tope de gasto', (r) => String(r.ai.skippedForBudget)),
      row('tokens entrada / salida', (r) => `${r.ai.inputTokens} / ${r.ai.outputTokens}`),
      row('costo', (r) => usd(r.ai.costMicroUsd)),
      row('latencia p50 / p95', (r) => `${ms(r.ai.p50Ms)} / ${ms(r.ai.p95Ms)}`),
    ]),
  ];
  return lines.join('\n');
}
