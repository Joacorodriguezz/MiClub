import type { Request, RequestHandler, Response } from 'express';
import type { SessionAuth } from '../../modules/auth/router';
import { HttpError } from '../errors/http-error';
import { centsToNumber } from '../utils/money';
import { asyncHandler } from './async-handler';
import { currentUserId, getTenant, tenantGuard, type TenantContext } from './tenant-context';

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
 * Ruta autenticada de un club: valida token y membresía, ejecuta el handler y
 * responde con lo que devuelve. `owner` la limita al dueño del club.
 */
export function tenantRoute(
  auth: SessionAuth | undefined,
  handler: (ctx: RouteContext) => Promise<unknown>,
  options: { owner?: boolean; status?: number } = {},
): RequestHandler[] {
  return [
    tenantGuard(auth),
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
