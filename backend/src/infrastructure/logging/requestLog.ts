import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { clubIdFromHeader, log } from './logger';

/**
 * El token de un link de pago, la clave de un cobro simulado y el de recuperación de contraseña son credenciales: no van
 * al log. (El link de recuperación de MiClub lleva el token en el fragmento y la API lo
 * recibe por POST, pero la ruta de la librería `/reset-password/:token` también se oculta.)
 */
export function loggablePath(url: string): string {
  return (url.split('?')[0] ?? '')
    .replace(/^(\/api\/v1\/public\/pay\/)[^/]+/, '$1[token]')
    .replace(/^(\/api\/v1\/public\/simulated-checkouts\/)[^/]+/, '$1[token]')
    .replace(/^(\/api\/auth\/reset-password\/)[^/]+/, '$1[token]');
}

/**
 * Log de cada response. No escribe el body, la query ni los headers:
 * ahí pueden venir el token, un email o un DNI.
 */
export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const requestId = randomUUID();
  res.setHeader('X-Request-Id', requestId);
  const started = process.hrtime.bigint();

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - started) / 1_000_000;
    log({
      level: res.statusCode >= 500 ? 'error' : 'info',
      msg: 'request',
      request_id: requestId,
      club_id: clubIdFromHeader(req.get('X-Organization-Id')),
      method: req.method,
      path: loggablePath(req.originalUrl),
      status: res.statusCode,
      duration_ms: Math.round(durationMs),
    });
  });

  next();
}
