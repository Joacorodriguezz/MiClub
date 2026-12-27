import type { Request, RequestHandler, Response } from 'express';
import { tenantGuard } from '../../modules/auth/tenant-guard';
import { type Access, hasPermission, requireAccess, requirePermission } from '../../modules/memberships/access';
import type { Permission } from '../../modules/memberships/permissions';
import type { HttpError } from '../../modules/auth/errors';
import type { SessionAuth } from '../types/session-auth';
import { centsToNumber } from '../utils/money';
import { asyncHandler } from './async-handler';
import { currentUserId, getTenant, type TenantContext } from './tenant-context';

/** Deja la respuesta lista para JSON: los montos `bigint` viajan como enteros de centavos. */
export function serialize(value: unknown): unknown {
  if (typeof value === 'bigint') return centsToNumber(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(serialize);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, serialize(v)]));
  }
  return value;
}

export interface RouteContext extends TenantContext {
  req: Request;
  res: Response;
  /** Id interno del usuario, para auditoría. Se llama dentro de `run`. */
  userId: (tx: Parameters<typeof currentUserId>[0]) => Promise<string>;
  /** ¿Tiene este permiso? Para afinar cuando la ruta dejó pasar con «alguno de». */
  can: (permission: Permission) => Promise<boolean>;
  /** Falla con un 403 que dice qué permiso falta. */
  need: (permission: Permission) => Promise<void>;
}

/**
 * Ruta autenticada de un club: valida token y membresía, exige `access` (un permiso, «alguno de» una
 * lista, `owner` o `staff`; ver `memberships/access`), ejecuta el handler y responde con lo que devuelve.
 * `access` es obligatorio: una ruta sin permiso declarado no compila, y el chequeo de arranque
 * (`assertRoutesDeclareAccess`) frena las que se armen a mano sin pasar por `tenantRoute`.
 * `outsider` cambia el 403 de quien no es del equipo por otra respuesta (para no distinguirlo de «no existe»).
 */
export function tenantRoute(
  auth: SessionAuth | undefined,
  access: Access,
  handler: (ctx: RouteContext) => Promise<unknown>,
  options: { status?: number; outsider?: () => HttpError } = {},
): RequestHandler[] {
  return [
    tenantGuard(auth, options.outsider),
    requireAccess(access),
    asyncHandler(async (req, res) => {
      const tenant = getTenant(req);
      const result = await handler({
        ...tenant,
        req,
        res,
        userId: (tx) => currentUserId(tx, tenant.authUserId),
        can: (permission) => hasPermission(req, permission),
        need: (permission) => requirePermission(req, permission),
      });
      if (!res.headersSent) res.status(options.status ?? 200).json(serialize(result ?? { ok: true }));
    }),
  ];
}
