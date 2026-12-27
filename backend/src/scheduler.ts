import { assertPaymentsAllowed } from './config/demoMode';
import { createServices } from './config/services';
import { assertDemoDatabaseFromEnv } from './infrastructure/database/demoGuard';
import { createRuntimeClient } from './infrastructure/database/runtimeClient';
import { assertDatabaseUtc } from './infrastructure/database/timezone';
import { drainJobs, enqueueReconciliations } from './infrastructure/jobs/queue';
import { log } from './infrastructure/logging/logger';
import { captureError, initSentry } from './infrastructure/observability/sentry';
import { createJobHandlers } from './jobs';

/**
 * Reconciliación programada (`node dist/scheduler.js`): cada `JOBS_INTERVAL_SECONDS` encola las
 * reconciliaciones y vacía la cola. Hace lo mismo que `npm run jobs`, sin que nadie lo dispare.
 */
const DEFAULT_INTERVAL_SECONDS = 900;
const MIN_INTERVAL_SECONDS = 10;
const MAX_INTERVAL_SECONDS = 24 * 3600;

/** Un valor ilegible o fuera de rango corta el arranque: mejor que correr sin pausa o una vez por año. */
export function readIntervalSeconds(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.JOBS_INTERVAL_SECONDS?.trim();
  if (!raw) return DEFAULT_INTERVAL_SECONDS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < MIN_INTERVAL_SECONDS || value > MAX_INTERVAL_SECONDS) {
    throw new Error(`JOBS_INTERVAL_SECONDS debe ser un entero entre ${MIN_INTERVAL_SECONDS} y ${MAX_INTERVAL_SECONDS}.`);
  }
  return value;
}

/** Espera que se corta al abortar. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}

/**
 * Una corrida a la vez: la pausa empieza cuando termina la anterior, así que no se superponen aunque
 * una tarde más que el intervalo. Una corrida que falla se registra y se reintenta en la siguiente.
 */
export async function runSchedule(options: {
  run: (signal: AbortSignal) => Promise<number>;
  intervalMs: number;
  signal: AbortSignal;
}): Promise<void> {
  const { run, intervalMs, signal } = options;
  while (!signal.aborted) {
    const started = Date.now();
    try {
      const count = await run(signal);
      log({ level: 'info', msg: `reconciliación: ${count} trabajos procesados`, duration_ms: Date.now() - started });
    } catch (error) {
      log({
        level: 'error',
        msg: `reconciliación: falló la corrida (${error instanceof Error ? error.name : 'error'})`,
        duration_ms: Date.now() - started,
      });
      captureError(error, { module: 'jobs', clubId: null, requestId: null });
    }
    await sleep(intervalMs, signal);
  }
}

async function main(): Promise<void> {
  initSentry();
  const url = process.env.RUNTIME_DATABASE_URL?.trim();
  if (!url) throw new Error('Falta RUNTIME_DATABASE_URL');
  assertPaymentsAllowed();
  const intervalSeconds = readIntervalSeconds();
  const controller = new AbortController();
  const stop = () => {
    log({ level: 'info', msg: 'reconciliación: se pidió cerrar, termina el trabajo en curso' });
    controller.abort();
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);

  const client = createRuntimeClient(url);
  try {
    await assertDatabaseUtc(client);
    await assertDemoDatabaseFromEnv(client);
    const services = createServices(client);
    const handlers = createJobHandlers(services);
    log({ level: 'info', msg: `reconciliación programada cada ${intervalSeconds} s` });
    await runSchedule({
      intervalMs: intervalSeconds * 1000,
      signal: controller.signal,
      run: async (signal) => {
        await enqueueReconciliations(client);
        return drainJobs(client, handlers, () => signal.aborted);
      },
    });
    log({ level: 'info', msg: 'reconciliación: cerrada' });
  } finally {
    await client.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    log({ level: 'error', msg: error instanceof Error ? error.message : 'reconciliación: error' });
    process.exitCode = 1;
  });
}
