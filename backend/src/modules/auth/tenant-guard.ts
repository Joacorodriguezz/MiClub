import type { RequestHandler } from 'express';
import type { SessionAuth } from '../../shared/types/session-auth';
import { requireTenant as requireSession } from './requireTenant';

/**
 * Middleware de las rutas de negocio. Sin auth configurada responde 503, igual
 * que `/session`: falla cerrado, nunca se toma el club de un header sin validar.
 */
export function tenantGuard(auth: SessionAuth | undefined): RequestHandler {
  if (!auth) {
    return (_req, res) => {
      res.status(503).json({ error: 'Auth no configurada' });
    };
  }
  return requireSession(auth.runtimeClient, auth.keys);
}
