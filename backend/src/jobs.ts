import { assertPaymentsAllowed } from './config/demoMode';
import { withTenant } from './infrastructure/database/tenant';
import type { Services } from './config/services';
import { createServices } from './config/services';
import { assertDemoDatabaseFromEnv } from './infrastructure/database/demoGuard';
import { createJobsClient } from './infrastructure/database/runtimeClient';
import { assertDatabaseUtc } from './infrastructure/database/timezone';
import { drainJobs, enqueueAutoIssues, enqueueLateFees, enqueueReconciliations, type JobHandler, MAX_ATTEMPTS } from './infrastructure/jobs/queue';
import { log } from './infrastructure/logging/logger';
import { initSentry } from './infrastructure/observability/sentry';
import { autoIssue } from './modules/finance/auto-issue.service';
import { applyLateFees } from './modules/finance/late-fees.service';
import { analyzeBatch } from './modules/imports/imports.service';
import { reconcile } from './modules/payments/reconcile.service';
import { flagUnsynced, syncPayment } from './modules/payments/sync.service';
import { suggestTransfer } from './modules/payments/transfers.service';

const field = (payload: unknown, name: string): string => {
  const value = (payload as Record<string, unknown> | null)?.[name];
  if (typeof value !== 'string') throw new Error(`Trabajo sin ${name}`);
  return value;
};

export function createJobHandlers(services: Services): Record<string, JobHandler> {
  return {
    'payments.sync': async (job) => {
      // Los trabajos encolados antes de ADR 0003 no dicen el proveedor.
      const { provider, account } = (job.payload ?? {}) as { provider?: string; account?: string };
      const resourceId = field(job.payload, 'resourceId');
      const lastAttempt = job.attempts >= MAX_ATTEMPTS;
      const outcome = await syncPayment(services, job.organizationId, resourceId, provider, account, lastAttempt)
        .catch(async (error: unknown) => {
          if (lastAttempt) await flagUnsynced(services, job.organizationId, resourceId, provider, account);
          throw error;
        });
      // El aviso puede llegar antes de que la API muestre el pago: se reintenta.
      if (outcome === 'not-found') throw new Error('El pago todavía no está disponible');
    },
    'finance.late-fees': async (job) => {
      await withTenant(job.organizationId, (tx) => applyLateFees(tx, job.organizationId), services.client, { timeoutMs: 60_000 });
    },
    'finance.auto-issue': (job) => autoIssue(services.client!, job.organizationId),
    'payments.reconcile': (job) => reconcile(services, job.organizationId),
    'imports.analyze': (job) => analyzeBatch(services, job.organizationId, field(job.payload, 'id')),
    'transfers.suggest': (job) => suggestTransfer(services, job.organizationId, field(job.payload, 'id')),
  };
}

/** `npm run jobs`: encola las reconciliaciones y los recargos por mora, vacía la cola y termina. */
async function main(): Promise<void> {
  initSentry();
  const url = process.env.RUNTIME_DATABASE_URL?.trim();
  if (!url) throw new Error('Falta RUNTIME_DATABASE_URL');
  assertPaymentsAllowed();
  const client = createJobsClient(url);
  try {
    // Nuestro mensaje (sin DSN ni datos): se muestra completo.
    await assertDatabaseUtc(client).catch((error: unknown) => {
      log({ level: 'error', msg: error instanceof Error ? error.message : 'La base no está en UTC' });
      throw error;
    });
    await assertDemoDatabaseFromEnv(client).catch((error: unknown) => {
      log({ level: 'error', msg: error instanceof Error ? error.message : 'No se pudo comprobar la base de la demo' });
      throw error;
    });
    await enqueueReconciliations(client);
    await enqueueLateFees(client);
    await enqueueAutoIssues(client);
    const count = await drainJobs(client, createJobHandlers(createServices(client)));
    log({ level: 'info', msg: `trabajos procesados: ${count}` });
  } finally {
    await client.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    log({ level: 'error', msg: `jobs: ${error instanceof Error ? error.name : 'error'}` });
    process.exitCode = 1;
  });
}
