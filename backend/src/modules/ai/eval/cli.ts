/**
 * Evaluación comparativa: reglas, DeepSeek y Claude sobre los mismos casos inventados.
 *
 *   npm run ai:eval                                  reglas, y cada modelo cuya clave esté en el entorno
 *   npm run ai:eval -- --providers rules,deepseek    elegir competidores
 *   npm run ai:eval -- --dry-run                     estimar costo sin llamar a nadie
 *   npm run ai:eval -- --max-usd 0.5 --out informe.json
 *   npm run ai:eval -- --no-guards                   medir al modelo sin la defensa contra instrucciones
 *
 * Claves: DEEPSEEK_API_KEY y ANTHROPIC_API_KEY (modelos con --deepseek-model y --claude-model).
 * Nunca corre con NODE_ENV=production: los casos son inventados y las llamadas se pagan.
 */
import { writeFileSync } from 'node:fs';
import { createClaudeProvider } from '../claude';
import { createDeepSeekProvider } from '../deepseek';
import { isKnownModel } from '../pricing';
import type { AiProvider } from '../provider';
import { SHEET_CASES, SHEET_DATASET_VERSION } from './dataset/sheets';
import { TRANSFER_CASES, TRANSFER_DATASET_VERSION } from './dataset/transfers';
import { formatReport } from './report';
import { collectRequestShapes, type Contender, estimateCostMicroUsd, evaluate } from './run';

function parseArgs(argv: string[]) {
  const args = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (!arg.startsWith('--')) continue;
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      args.set(arg.slice(2), next);
      i += 1;
    } else flags.add(arg.slice(2));
  }
  return { args, flags };
}

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('La evaluación no corre con NODE_ENV=production');
  const { args, flags } = parseArgs(process.argv.slice(2));
  const wanted = (args.get('providers') ?? 'rules,deepseek,claude').split(',').map((s) => s.trim());
  const injectionGuard = !flags.has('no-guards');
  const maxMicroUsd = Math.round(Number(args.get('max-usd') ?? 1) * 1_000_000);
  const models = {
    deepseek: args.get('deepseek-model') ?? 'deepseek-flash',
    claude: args.get('claude-model') ?? 'claude-opus-5-6',
  };

  if (flags.has('dry-run')) {
    const shapes = await collectRequestShapes({ injectionGuard });
    console.log(`Estimación sin llamar a nadie (${shapes.length} llamadas al modelo; tokens a ojo, ${3.5} caracteres por token):`);
    for (const [name, model, factor] of [['DeepSeek', models.deepseek, 1], ['Claude', models.claude, 1.3]] as const) {
      const e = estimateCostMicroUsd(shapes, model, factor);
      console.log(`  ${name} ${model}: ~${e.inputTokens} tokens de entrada, ~${e.outputTokens} de salida, ~US$ ${(e.costMicroUsd / 1_000_000).toFixed(4)}${isKnownModel(model) ? '' : ' (modelo sin precio en la tabla: se usa el más caro)'}`);
    }
    return;
  }

  const contenders: Contender[] = [];
  const skipped: string[] = [];
  const add = (id: 'deepseek' | 'claude', label: string, make: () => AiProvider | null, keyName: string) => {
    if (!wanted.includes(id)) return;
    const provider = make();
    if (provider) contenders.push({ id, label, provider });
    else skipped.push(`${label}: omitido, falta ${keyName}`);
  };
  if (wanted.includes('rules')) contenders.push({ id: 'rules', label: 'Reglas', provider: null });
  add('deepseek', 'DeepSeek', () => createDeepSeekProvider({ ...process.env, AI_MODEL: models.deepseek }), 'DEEPSEEK_API_KEY');
  add('claude', 'Claude', () => createClaudeProvider({ ...process.env, AI_MODEL: models.claude }), 'ANTHROPIC_API_KEY');
  if (contenders.length === 0) throw new Error('No hay nada que evaluar: indicá --providers');

  const reports = [];
  for (const contender of contenders) {
    console.error(`Evaluando ${contender.label}...`);
    reports.push(await evaluate(contender, { maxCostMicroUsd: maxMicroUsd, injectionGuard }));
  }
  console.log(formatReport(reports, { sheets: SHEET_CASES.length, transfers: TRANSFER_CASES.length, version: `${SHEET_DATASET_VERSION}/${TRANSFER_DATASET_VERSION}` }));
  for (const line of skipped) console.log(line);
  const out = args.get('out');
  if (out) {
    writeFileSync(out, JSON.stringify({ injectionGuard, reports }, null, 2));
    console.log(`Detalle por caso: ${out}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
