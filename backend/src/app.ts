import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import express, { type Express, type Request, type RequestHandler, type Response } from 'express';
import { buildCorsOptions } from './config/cors';
import { isDemoMode } from './config/demoMode';
import { log } from './infrastructure/logging/logger';
import { requestLogger } from './infrastructure/logging/requestLog';
import { captureError } from './infrastructure/observability/sentry';
import { createSessionRouter, type SessionAuth } from './modules/auth/router';
import { readTrustProxy } from './modules/auth/clientIp';
import { createCardsRouter } from './modules/memberships/cards.routes';
import { createInvitationsRouter, createPublicInvitationsRouter } from './modules/memberships/invitations.routes';
import { createMemberRouter } from './modules/memberships/member.routes';
import { createPermissionsRouter } from './modules/memberships/permissions.routes';
import type { Services } from './config/services';
import { createImportsRouter } from './modules/imports/imports.routes';
import { createOrganizationsRouter } from './modules/organizations/organizations.routes';
import { createCollectionRouter, createPublicRouter } from './modules/payments/online.routes';
import { createTransfersRouter } from './modules/payments/transfers.routes';
import { createPeopleRouter } from './modules/people/people.routes';
import { createFinanceRouter } from './modules/finance/finance.routes';
import { createDisciplineBillingRouter } from './modules/finance/disciplines.routes';
import { createLibretaRouter } from './modules/finance/libreta.routes';
import { createSportsRouter } from './modules/sports/sports.routes';
import { createSquadsRouter } from './modules/squads/squads.routes';
import { createPaymentsRouter } from './modules/payments/payments.routes';
import { errorHandler } from './shared/http/error-handler';
import { assertRoutesDeclareAccess } from './shared/http/route-access';
import { supportInfo } from './config/support';
import { AUTH_BASE_PATH } from './modules/auth/identityConstants';
import { readTrustedOrigins } from './config/auth';
import { originGuard } from './shared/http/origin-guard';

/**
 * Sonda de readiness. El default ejecuta `SELECT 1` contra DATABASE_URL.
 * En el servidor, con auth configurada, prueba el rol de runtime.
 */
export type ReadinessProbe = () => Promise<unknown>;

/** La sonda no puede colgar el health check del orquestador. */
const READINESS_TIMEOUT_MS = 2000;
/** Un monitor frecuente no golpea la base en cada request. */
const READINESS_CACHE_MS = 5000;

function withTimeout(probe: ReadinessProbe, ms: number): Promise<unknown> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('readiness timeout')), ms);
  });
  return Promise.race([probe(), timeout]).finally(() => clearTimeout(timer));
}

/**
 * Carga el cliente Prisma solo al atender `/ready`, para que `/health` y los
 * tests que no tocan la base puedan importar la app sin DATABASE_URL.
 */
async function defaultReadinessProbe(): Promise<void> {
  const { checkDatabase } = await import('./infrastructure/database/readiness');
  await checkDatabase();
}

/**
 * Construye la aplicación Express.
 *
 * Cada módulo de `src/modules/*` expone su router y se monta acá; los de
 * negocio, bajo `/api/v1` y detrás del middleware de auth.
 * No agregar lógica de dominio en este archivo.
 */
export function createApp(options?: {
  readinessProbe?: ReadinessProbe;
  auth?: SessionAuth;
  /** Identidad propia (Better Auth) en `/api/auth/*`. Va antes del body parser: la librería lee el body por su cuenta. */
  identityHandler?: RequestHandler;
  /**
   * Orígenes del navegador que pueden hacer pedidos que cambian estado (el del frontend). Sin esto, los de
   * `FRONTEND_URL` y `CORS_ORIGIN`. Un `Origin` que no esté en la lista recibe 403.
   */
  trustedOrigins?: string[];
  /** Mercado Pago, IA y cifrado. Sin esto, esas funciones responden 503. */
  services?: Services;
}): Express {
  const readinessProbe = options?.readinessProbe ?? defaultReadinessProbe;
  let lastReadiness: { ok: boolean; at: number } | null = null;
  const app = express();
  app.disable('x-powered-by');
  // Solo se confía en el X-Forwarded-For de los proxies listados en TRUST_PROXY (ver `readTrustProxy`).
  // De ahí sale la IP real del límite de pedidos y del de intentos de ingreso.
  app.set('trust proxy', readTrustProxy());

  // CORS antes del body parser: JSON inválido sigue respondiendo con headers CORS.
  app.use(cors(buildCorsOptions()));
  app.use(requestLogger);
  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Strict-Transport-Security': 'max-age=31536000',
    });
    next();
  });
  // CSRF: todo lo que cambia estado (también el ingreso y el cierre de sesión) valida el origen.
  app.use(originGuard(options?.trustedOrigins ?? readTrustedOrigins()));
  // La identidad lee el body por su cuenta: va antes de express.json() y del límite de /api/v1.
  if (options?.identityHandler) app.all(`${AUTH_BASE_PATH}/*`, options.identityHandler);
  app.use(
    '/api/v1',
    rateLimit({
      windowMs: 60_000, limit: 600, standardHeaders: true, legacyHeaders: false,
      // Los avisos de Mercado Pago comparten IP entre todos los clubes.
      skip: (req) => req.path.startsWith('/webhooks/'),
      message: { error: 'Demasiados pedidos. Esperá un minuto' },
    }),
  );
  // El archivo del importador se recibe crudo en su ruta, después de validar la sesión.
  const parseJson = express.json();
  app.use((req, res, next) =>
    req.method === 'POST' && req.path === '/api/v1/imports' ? next() : parseJson(req, res, next),
  );

  // `/api/health` y `/api/ready`: el mismo estado por el camino que el navegador usa (proxy `/api`).
  // `demo` es lo que la web consulta para mostrar la franja de demo, también antes de ingresar.
  app.get(['/health', '/api/health'], (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
      demo: isDemoMode(),
    });
  });

  // Readiness: la base responde. El error no se devuelve: puede incluir el DSN.
  app.get(['/ready', '/api/ready'], async (_req: Request, res: Response) => {
    if (lastReadiness && Date.now() - lastReadiness.at < READINESS_CACHE_MS) {
      res
        .status(lastReadiness.ok ? 200 : 503)
        .json({ status: lastReadiness.ok ? 'ok' : 'unavailable' });
      return;
    }
    try {
      await withTimeout(readinessProbe, READINESS_TIMEOUT_MS);
      lastReadiness = { ok: true, at: Date.now() };
      res.status(200).json({ status: 'ok' });
    } catch (error) {
      // Mientras dura el cache, un fallo repetido no vuelve a loguear ni a ir a Sentry.
      lastReadiness = { ok: false, at: Date.now() };
      const requestId = res.getHeader('X-Request-Id');
      log({
        level: 'error',
        msg: 'ready: la base no respondió',
        request_id: typeof requestId === 'string' ? requestId : null,
        club_id: null,
      });
      captureError(error, {
        module: 'platform',
        clubId: null,
        requestId: typeof requestId === 'string' ? requestId : null,
      });
      res.status(503).json({ status: 'unavailable' });
    }
  });

  // Público: la pantalla «perdí el acceso» dice a quién escribir.
  app.get('/api/v1/public/support', (_req: Request, res: Response) => {
    res.status(200).json(supportInfo());
  });

  app.use(createSessionRouter(options?.auth));
  const { auth, services } = options ?? {};
  app.use(
    '/api/v1',
    createPublicRouter(services),
    createPublicInvitationsRouter(auth),
    createOrganizationsRouter(auth),
    createPermissionsRouter(auth),
    createInvitationsRouter(services, auth),
    createMemberRouter(services, auth),
    createPeopleRouter(auth),
    createCardsRouter(auth),
    createFinanceRouter(auth),
    createSportsRouter(auth),
    createSquadsRouter(auth),
    createDisciplineBillingRouter(auth),
    createLibretaRouter(auth),
    createPaymentsRouter(auth),
    createCollectionRouter(services, auth),
    createTransfersRouter(services, auth),
    createImportsRouter(services, auth),
  );

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not Found' });
  });

  app.use(errorHandler);

  // Una ruta del equipo del club sin permiso declarado no deja arrancar.
  assertRoutesDeclareAccess(app);

  return app;
}
