import type { ErrorRequestHandler, NextFunction, Request, Response } from 'express';
import { isProductionLike } from '../../config/environment';
import { clubIdFromHeader } from '../../infrastructure/logging/logger';
import { captureError, moduleFromPath } from '../../infrastructure/observability/sentry';
import { HttpError, isUniqueViolation } from '../errors/http-error';

/**
 * La base frenó una acción de dinero por falta de permiso (trigger con 42501): al dueño le sacaron el
 * permiso a esta persona justo mientras operaba. Es un 403, no un error del servidor.
 */
export function isPermissionDenied(err: unknown): boolean {
  const meta = (err as { meta?: { driverAdapterError?: { cause?: { originalCode?: string; originalMessage?: string } } } } | null)?.meta;
  const cause = meta?.driverAdapterError?.cause;
  return cause?.originalCode === '42501' && /^Falta el permiso/.test(cause.originalMessage ?? '');
}

function statusOf(err: unknown): number {
  if (typeof err !== 'object' || err === null) return 500;
  if (isPermissionDenied(err)) return 403;
  if ('type' in err && err.type === 'entity.parse.failed') return 400;
  if (isUniqueViolation(err)) return 409;
  if ('status' in err && typeof err.status === 'number') return err.status;
  return 500;
}

/**
 * Error handler único de la API. Los errores 4xx devuelven su mensaje; los 5xx,
 * un mensaje genérico (el stack solo fuera de producción) y se reportan a Sentry.
 */
export const errorHandler: ErrorRequestHandler = (
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
) => {
  const status = statusOf(err);
  let message = 'Internal Server Error';
  if (status === 409 && isUniqueViolation(err)) {
    message = 'Ya existe un registro con esos datos';
  } else if (isPermissionDenied(err)) {
    message = `${(err as { meta: { driverAdapterError: { cause: { originalMessage: string } } } }).meta.driverAdapterError.cause.originalMessage}. Pedíselo al dueño del club.`;
  } else if (
    status < 500 &&
    typeof err === 'object' &&
    err !== null &&
    'message' in err &&
    typeof err.message === 'string'
  ) {
    message = err.message;
  }
  const body: { error: string; permission?: unknown; stack?: string } = { error: message };
  // El 403 por un permiso que falta dice cuál: la pantalla lo muestra.
  if (status === 403 && typeof err === 'object' && err !== null && 'permission' in err) body.permission = err.permission;

  if (status < 500 && err instanceof HttpError && err.details) Object.assign(body, err.details);

  if (
    !isProductionLike() &&
    typeof err === 'object' &&
    err !== null &&
    'stack' in err &&
    typeof err.stack === 'string'
  ) {
    body.stack = err.stack;
  }

  if (status >= 500) {
    const requestId = res.getHeader('X-Request-Id');
    captureError(err, {
      module: moduleFromPath(req.path),
      clubId: clubIdFromHeader(req.get('X-Organization-Id')),
      requestId: typeof requestId === 'string' ? requestId : null,
    });
  }

  res.status(status).json(body);
};
