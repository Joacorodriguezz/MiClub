import { BUSY_RETRY_SECONDS } from './poolExhaustion';
import type { Request, RequestHandler, Response } from 'express';
import type { SessionAuth as SessionAuthConfig } from '../../shared/types/session-auth';
import type { TenantTransaction, TenantTransactionOptions } from '../../infrastructure/database/tenant';
import { assertRuntimeConnection, RuntimeRoleRejected } from '../../infrastructure/database/runtimeClient';
import { authenticate, readBearerToken } from './authenticate';
import { AuthUnavailableError, BadRequestError, ForbiddenError, HttpError } from './errors';
import { findMembershipRole, type MembershipRoleName } from './membership';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SessionAuthContext = {
  authUserId: string;
  organizationId: string;
  role: MembershipRoleName;
};

export type WithTenant = <T>(
  fn: (tx: TenantTransaction) => Promise<T>,
  options?: TenantTransactionOptions,
) => Promise<T>;

declare global {
  namespace Express {
    interface Request {
      auth?: SessionAuthContext;
      withTenant?: WithTenant;
    }
  }
}

/**
 * Valida el access token, comprueba la membresía y deja `req.withTenant`
 * atado a ese club y al cliente de runtime. No usa el cliente de migraciones.
 * `outsider`: respuesta para quien no es del equipo, en vez del 403 «Sin acceso».
 */
export function requireTenant(auth: SessionAuthConfig, outsider?: () => Error): RequestHandler {
  return (req, res, next) => {
    attachTenant(req, auth)
      .then(() => next())
      .catch((error: unknown) => {
        // Por el manejador de errores de la app: sale idéntica a la que lanza la propia ruta.
        if (outsider && error instanceof ForbiddenError) next(outsider());
        else sendAuthError(res, error);
      });
  };
}

export function sendAuthError(res: Response, error: unknown): void {
  if (error instanceof HttpError) {
    if (error.status === 503) res.set('Retry-After', String(BUSY_RETRY_SECONDS));
    res.status(error.status).json({ error: error.message });
    return;
  }
  res.status(500).json({ error: 'Internal Server Error' });
}

async function attachTenant(req: Request, auth: SessionAuthConfig): Promise<void> {
  const runtimeClient = auth.runtimeClient;
  const { authUserId } = await authenticate(req, auth);

  const organizationId = req.get('X-Organization-Id')?.trim();
  if (!organizationId || !UUID_PATTERN.test(organizationId)) {
    throw new BadRequestError();
  }

  try {
    await assertRuntimeConnection(runtimeClient);
  } catch (error) {
    if (error instanceof RuntimeRoleRejected) {
      throw new AuthUnavailableError();
    }
    throw error;
  }

  const role = await findMembershipRole(runtimeClient, authUserId, organizationId);
  if (!role) {
    throw new ForbiddenError();
  }

  req.auth = { authUserId, organizationId, role };
  req.withTenant = async (fn, options) => {
    const { withTenant } = await import('../../infrastructure/database/tenant');
    return withTenant(organizationId, fn, runtimeClient, options);
  };
}

export { readBearerToken };
