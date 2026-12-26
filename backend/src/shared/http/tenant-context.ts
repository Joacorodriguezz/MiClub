import type { Request } from 'express';
import type { TenantTransaction, TenantTransactionOptions } from '../../infrastructure/database/tenant';
import { HttpError } from '../errors/http-error';

/**
 * Contexto del request autenticado, tal como lo deja el middleware del módulo
 * `auth` (`tenantGuard`): JWT válido, membresía activa en el club de
 * `X-Organization-Id` y `withTenant` atado a ese club con el cliente de runtime.
 */
export interface TenantContext {
  organizationId: string;
  authUserId: string;
  run: <T>(
    fn: (tx: TenantTransaction) => Promise<T>,
    options?: TenantTransactionOptions,
  ) => Promise<T>;
}

const unauthorized = () =>
  new HttpError(401, 'Se requiere un usuario autenticado con un club seleccionado');

export function getTenant(req: Request): TenantContext {
  if (!req.auth || !req.withTenant) {
    throw unauthorized();
  }
  return {
    organizationId: req.auth.organizationId,
    authUserId: req.auth.authUserId,
    run: req.withTenant,
  };
}

/**
 * Id interno (`users.id`) del usuario autenticado, para las columnas de
 * auditoría (`issued_by_user_id`, `recorded_by_user_id`). RLS deja ver solo a
 * los miembros del club, y el middleware ya comprobó que lo es.
 */
export async function currentUserId(tx: TenantTransaction, authUserId: string): Promise<string> {
  const user = await tx.user.findFirst({
    where: { authUserId, deletedAt: null },
    select: { id: true },
  });
  if (!user) {
    throw unauthorized();
  }
  return user.id;
}
