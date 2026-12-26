import type { RequestHandler } from 'express';
import { ForbiddenError, UnauthorizedError } from './errors';
import type { MembershipRoleName } from './membership';
import { sendAuthError } from './requireTenant';

/**
 * Deja pasar solo a los roles listados. Va después de `requireTenant`, que
 * deja `req.auth.role` leído de la base (`app_membership_role`), nunca de un
 * header ni del body. Sin roles listados, nadie pasa (falla cerrado).
 *
 * Control interino por rol: el modelo de permisos por club (el owner asigna
 * permisos a tesorero y cobrador) queda pendiente. ADMIN no equivale a tesorero.
 */
export function requireRole(...allowed: MembershipRoleName[]): RequestHandler {
  return (req, res, next) => {
    const role = req.auth?.role;
    if (!role) {
      sendAuthError(res, new UnauthorizedError());
      return;
    }
    if (!allowed.includes(role)) {
      sendAuthError(res, new ForbiddenError());
      return;
    }
    next();
  };
}
