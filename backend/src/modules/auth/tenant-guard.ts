import type { RequestHandler } from 'express';
import type { SessionAuth } from '../../shared/types/session-auth';
import type { HttpError } from './errors';
import { requireTenant as requireSession } from './requireTenant';

/**
 * Middleware de las rutas de negocio. Sin auth configurada responde 503, igual
 * que `/session`: falla cerrado, nunca se toma el club de un header sin validar.
 */
export function tenantGuard(auth: SessionAuth | undefined, outsider?: () => HttpError): RequestHandler {
  if (!auth) {
    return (_req, res) => {
      res.status(503).json({ error: 'El servicio no está disponible. Probá de nuevo en un minuto' });
    };
  }
  return requireSession(auth, outsider);
}
