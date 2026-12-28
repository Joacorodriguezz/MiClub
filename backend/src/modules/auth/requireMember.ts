import type { Request, RequestHandler } from 'express';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { withMember } from '../../infrastructure/database/member';
import { assertRuntimeConnection } from '../../infrastructure/database/runtimeClient';
import type { SessionAuth } from '../../shared/types/session-auth';
import { authenticate } from './authenticate';
import { AuthUnavailableError, BadRequestError, HttpError } from './errors';
import { sendAuthError } from './requireTenant';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MemberContext {
  authUserId: string;
  /** `users.id`. */
  userId: string;
  organizationId: string;
  /** Transacción como socio: club + cuenta vinculada, en la base. */
  run: <T>(fn: (tx: TenantTransaction) => Promise<T>) => Promise<T>;
}

const members = new WeakMap<Request, MemberContext>();

/** El mismo error para un club que no existe y para uno donde no hay vínculo: no se revela cuál. */
const notFound = () => new HttpError(404, 'No encontrado');

/**
 * Rutas del socio (`/api/v1/me/...`). Exige sesión viva y, en el club de `X-Organization-Id`,
 * al menos un vínculo vigente con una persona del padrón. El vínculo se resuelve en la base
 * en cada pedido (no va en el JWT): revocarlo corta el acceso de inmediato.
 *
 * No concede nada de administración: las rutas administrativas siguen exigiendo membresía.
 */
export function requireMember(auth: SessionAuth | undefined): RequestHandler {
  return (req, res, next) => {
    void (async () => {
      const { authUserId } = await authenticate(req, auth);
      const client = auth!.memberClient ?? auth!.runtimeClient;
      const organizationId = req.get('X-Organization-Id')?.trim();
      if (!organizationId || !UUID_PATTERN.test(organizationId)) throw new BadRequestError();
      await assertRuntimeConnection(client).catch(() => {
        throw new AuthUnavailableError();
      });
      const [row] = await client.$queryRaw<{ id: string | null }[]>`SELECT app_user_id(${authUserId}::uuid) AS id`;
      const userId = row?.id;
      if (!userId) throw notFound();
      const linked = await withMember(organizationId, userId, (tx) => tx.personUserLink.count({ where: { revokedAt: null } }), client);
      if (linked === 0) throw notFound();
      members.set(req, {
        authUserId, userId, organizationId,
        run: (fn) => withMember(organizationId, userId, fn, client),
      });
    })().then(
      () => next(),
      (error: unknown) => sendAuthError(res, error),
    );
  };
}

export function getMember(req: Request): MemberContext {
  const member = members.get(req);
  if (!member) throw new HttpError(401, 'No autorizado');
  return member;
}
