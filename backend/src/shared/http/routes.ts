import type { Request, RequestHandler, Response } from 'express';
import type { MembershipRoleName } from '../../modules/auth/membership';
import { requireRole } from '../../modules/auth/requireRole';
import { tenantGuard } from '../../modules/auth/tenant-guard';
import { HttpError } from '../errors/http-error';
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
}

/**
 * Roles que hoy operan la cobranza y la configuración del club. Es el punto de
 * extensión del modelo de permisos: cuando el OWNER pueda asignar permisos a
 * tesorero y cobradores, se reemplaza acá y en `requireRole`, no ruta por ruta.
 */
export const COBRANZA_ROLES: readonly MembershipRoleName[] = ['OWNER', 'ADMIN'];

/**
 * Ruta autenticada de un club: valida token y membresía, exige uno de los roles
 * de `roles` (por defecto `COBRANZA_ROLES`: OWNER y ADMIN), ejecuta el handler y
 * responde con lo que devuelve. `owner` la limita al dueño del club.
 */
export function tenantRoute(
  auth: SessionAuth | undefined,
  handler: (ctx: RouteContext) => Promise<unknown>,
  options: { owner?: boolean; status?: number; roles?: readonly MembershipRoleName[] } = {},
): RequestHandler[] {
  return [
    tenantGuard(auth),
    requireRole(...(options.roles ?? COBRANZA_ROLES)),
    asyncHandler(async (req, res) => {
      const tenant = getTenant(req);
      if (options.owner && req.auth?.role !== 'OWNER') {
        throw new HttpError(403, 'Solo el dueño del club puede hacer esto');
      }
      const result = await handler({
        ...tenant,
        req,
        res,
        userId: (tx) => currentUserId(tx, tenant.authUserId),
      });
      if (!res.headersSent) res.status(options.status ?? 200).json(serialize(result ?? { ok: true }));
    }),
  ];
}
