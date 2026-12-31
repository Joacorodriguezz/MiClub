import type { Prisma, PrismaClient } from '@prisma/client';
import { type TenantTransaction, withTenant } from '../database/tenant';
import { log } from '../logging/logger';
import { captureError } from '../observability/sentry';

export const MAX_ATTEMPTS = 5;
const POLL_MS = 5_000;
const RECONCILE_CHECK_MS = 10 * 60_000;

export interface ClaimedJob {
  id: string;
  organizationId: string;
  type: string;
  payload: unknown;
  attempts: number;
}

export type JobHandler = (job: ClaimedJob) => Promise<void>;

/** Encola en la misma transacción que el cambio. Con la misma clave no se duplica y devuelve false. */
export async function enqueue(
  tx: TenantTransaction,
  organizationId: string,
  job: { type: string; payload: Prisma.InputJsonValue; dedupeKey: string },
): Promise<boolean> {
  return (await tx.job.createMany({ data: [{ organizationId, ...job }], skipDuplicates: true })).count > 0;
}

/** Procesa un trabajo. Devuelve false si no había ninguno. */
export async function runNextJob(client: PrismaClient, handlers: Record<string, JobHandler>): Promise<boolean> {
  const [row] = await client.$queryRaw<
    { id: string; organization_id: string; type: string; payload: unknown; attempts: number }[]
  >`SELECT id, organization_id, type, payload, attempts FROM app_claim_job()`;
  if (!row) return false;
  const job: ClaimedJob = {
    id: row.id, organizationId: row.organization_id, type: row.type, payload: row.payload, attempts: row.attempts,
  };
  const started = Date.now();
  let data: Prisma.JobUpdateManyMutationInput;
  try {
    const handler = handlers[job.type];
    if (!handler) throw new Error(`Tipo de trabajo desconocido: ${job.type}`);
    await handler(job);
    data = { status: 'DONE', finishedAt: new Date(), lastError: null };
  } catch (error) {
    const failed = job.attempts >= MAX_ATTEMPTS;
    data = {
      status: failed ? 'FAILED' : 'PENDING',
      // 30 s, 1 min, 2 min, 4 min.
      runAt: new Date(Date.now() + 30_000 * 2 ** (job.attempts - 1)),
      finishedAt: failed ? new Date() : null,
      lastError: (error instanceof Error ? error.name : 'Error').slice(0, 200),
    };
    captureError(error, { module: 'jobs', clubId: job.organizationId, requestId: job.id });
  }
  await withTenant(
    job.organizationId,
    // `attempts` evita que un worker que se creía muerto pise el resultado del que lo retomó.
    (tx) => tx.job.updateMany({ where: { id: job.id, organizationId: job.organizationId, attempts: job.attempts }, data }),
    client,
  );
  log({
    level: data.status === 'DONE' ? 'info' : 'error',
    msg: `job ${job.type} ${String(data.status)}`,
    request_id: job.id,
    club_id: job.organizationId,
    duration_ms: Date.now() - started,
  });
  return true;
}

export async function enqueueReconciliations(client: PrismaClient): Promise<void> {
  await client.$queryRaw`SELECT 1 AS ok FROM app_enqueue_reconciliations()`;
}

/** Encola el recargo por mora de los clubes que lo tienen encendido. */
export async function enqueueLateFees(client: PrismaClient): Promise<void> {
  await client.$queryRaw`SELECT 1 AS ok FROM app_enqueue_late_fees()`;
}

/** Encola la emisión automática de cuotas de los clubes que la tienen encendida y ya llegaron a su día. */
export async function enqueueAutoIssues(client: PrismaClient, now: Date = new Date()): Promise<void> {
  await client.$queryRaw`SELECT 1 AS ok FROM app_enqueue_auto_issues(${now}::timestamptz)`;
}

/** Vacía la cola y termina. Para correr como tarea programada (`npm run jobs`). */
export async function drainJobs(
  client: PrismaClient,
  handlers: Record<string, JobHandler>,
  shouldStop: () => boolean = () => false,
): Promise<number> {
  let count = 0;
  while (!shouldStop() && (await runNextJob(client, handlers))) count += 1;
  return count;
}

/** Worker dentro del proceso de la API. `wake` evita esperar el próximo sondeo. */
export function startWorker(
  client: PrismaClient,
  handlers: Record<string, JobHandler>,
): { wake: () => void; stop: () => Promise<void> } {
  let stopped = false;
  let running: Promise<void> | null = null;
  let again = false;
  let lastReconcile = 0;

  const tick = () => {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    running = (async () => {
      do {
        again = false;
        if (Date.now() - lastReconcile > RECONCILE_CHECK_MS) {
          await enqueueReconciliations(client);
          await enqueueLateFees(client);
          await enqueueAutoIssues(client);
          lastReconcile = Date.now();
        }
        while (!stopped && (await runNextJob(client, handlers)));
      } while (again && !stopped);
    })()
      .catch((error: unknown) => {
        log({ level: 'error', msg: 'worker: no se pudo leer la cola' });
        captureError(error, { module: 'jobs', clubId: null, requestId: null });
      })
      .finally(() => {
        running = null;
      });
  };
  const timer = setInterval(tick, POLL_MS);
  tick();
  return {
    wake: tick,
    async stop() {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}
