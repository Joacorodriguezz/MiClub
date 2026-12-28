import { createApp } from './app';
import { buildCorsOptions, validateProductionEnv } from './config/cors';
import { checkRuntimeDatabase } from './infrastructure/database/readiness';
import { createServices } from './config/services';
import { startWorker } from './infrastructure/jobs/queue';
import { createJobHandlers } from './jobs';
import { createMemberClient, createRuntimeClient } from './infrastructure/database/runtimeClient';
import { assertDatabaseUtc } from './infrastructure/database/timezone';
import { assertDemoDatabase } from './infrastructure/database/demoGuard';
import { log } from './infrastructure/logging/logger';
import { initSentry } from './infrastructure/observability/sentry';
import { readAuthEnv, validateAuthProductionEnv } from './config/auth';
import { isDemoMode } from './config/demoMode';
import { isProductionLike } from './config/environment';
import { createIdentity, readLimitOverrides, type Identity } from './modules/auth/identity';
import type { SessionAuth } from './shared/types/session-auth';

/**
 * Punto de entrada del proceso. Levanta el servidor HTTP.
 * El ambiente inyecta PORT; en local usa 3000. Bind 0.0.0.0 para correr en un contenedor.
 */
if (!initSentry()) {
  log({ level: 'info', msg: 'Sentry desactivado: falta SENTRY_DSN' });
}

const productionEnvError = validateProductionEnv();
if (productionEnvError) {
  log({ level: 'error', msg: productionEnvError });
  process.exit(1);
}

const authEnvError = validateAuthProductionEnv();
if (authEnvError) {
  log({ level: 'error', msg: authEnvError });
  process.exit(1);
}

if (isDemoMode()) {
  log({ level: 'warn', msg: 'MODO DEMO: datos inventados, cobro simulado y mails sin enviar. No cargar datos reales.' });
}

try {
  buildCorsOptions();
} catch (error) {
  log({
    level: 'error',
    msg: error instanceof Error ? error.message : 'Error al configurar CORS.',
  });
  process.exit(1);
}

const PORT = Number(process.env.PORT ?? 3000);
// Debe declararse antes de createAuth(): la función lo asigna al crearse.
let identity: Identity | null = null;
const auth = createAuth();
if (!auth && isProductionLike()) {
  // Sin auth la API respondería 503 en todo lo autenticado con /health en verde.
  log({ level: 'error', msg: 'En producción la auth es obligatoria. No se levanta el servidor.' });
  process.exit(1);
}

function createConfiguredServices() {
  if (!auth) return undefined;
  try {
    const created = createServices(auth.runtimeClient);
    if (!created.payments) log({ level: 'warn', msg: 'Cobro online desactivado: faltan credenciales de Mercado Pago' });
    if (!created.ai) log({ level: 'warn', msg: 'IA desactivada: falta ANTHROPIC_API_KEY' });
    return created;
  } catch (error) {
    log({ level: 'error', msg: error instanceof Error ? error.message : 'Error de configuración' });
    process.exit(1);
  }
}

function createAuth(): SessionAuth | undefined {
  const databaseUrl = process.env.RUNTIME_DATABASE_URL?.trim();
  const authEnv = readAuthEnv();
  if (!databaseUrl || !authEnv) {
    log({
      level: 'error',
      msg: 'Auth deshabilitada: faltan RUNTIME_DATABASE_URL, AUTH_BASE_URL, AUTH_DATABASE_URL o BETTER_AUTH_SECRET.',
    });
    return undefined;
  }
  identity = createIdentity({ env: authEnv, limits: readLimitOverrides() });
  // Los contadores de intentos vencidos se borran cada 10 minutos.
  identity.startCleanup();
  return {
    runtimeClient: createRuntimeClient(databaseUrl),
    memberClient: createMemberClient(databaseUrl),
    keys: identity.keys,
    sessionAlive: (sessionId) => identity!.sessionAlive(sessionId),
    identity,
    frontendUrl: authEnv.frontendUrl,
  };
}

/**
 * La API no escucha ni procesa trabajos si la sesión de la base no está en UTC:
 * adapter-pg correría las fechas y los jobs no arrancarían.
 */
async function start(): Promise<void> {
  if (auth) {
    try {
      await assertDatabaseUtc(auth.runtimeClient);
    } catch (error) {
      log({ level: 'error', msg: error instanceof Error ? error.message : 'No se pudo comprobar la zona horaria de la base.' });
      process.exit(1);
    }
  }
  // En modo demo hay auth sí o sí (la demo es production-like): la base no puede tener clubes reales.
  if (auth && identity && isDemoMode()) {
    try {
      await assertDemoDatabase(auth.runtimeClient, identity.pool);
    } catch (error) {
      log({ level: 'error', msg: error instanceof Error ? error.message : 'No se pudo comprobar la base de la demo.' });
      process.exit(1);
    }
  }

  const services = createConfiguredServices();
  const worker = services ? startWorker(services.client, createJobHandlers(services)) : null;
  if (services && worker) services.wakeWorker = worker.wake;

  // Con auth, /ready prueba el rol de runtime: es la conexión de todo el tráfico autenticado.
  const app = createApp({
    auth,
    identityHandler: identity?.handler,
    services,
    readinessProbe: auth ? () => checkRuntimeDatabase(auth.runtimeClient) : undefined,
  });

  const server = app.listen(PORT, '0.0.0.0', () => {
    log({ level: 'info', msg: 'escuchando' });
  });

  // El hosting avisa antes de reemplazar la instancia: se termina lo que está en curso.
  process.once('SIGTERM', () => {
    server.close();
    void Promise.resolve(worker?.stop())
      .then(() => Promise.all([auth?.runtimeClient.$disconnect(), auth?.memberClient?.$disconnect(), identity?.close()]))
      .finally(() => process.exit(0));
  });
}

void start();
