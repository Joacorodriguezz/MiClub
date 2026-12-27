import type { Request, RequestHandler } from 'express';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { HttpError } from '../../shared/errors/http-error';
import { UnauthorizedError } from '../auth/errors';
import { sendAuthError } from '../auth/requireTenant';
import { isPermission, PERMISSION_LABELS, type Permission } from './permissions';

/**
 * Lo que una ruta le exige a quien llama:
 * - un permiso, o una lista de la que alcanza con uno (`['a', 'b']` = a o b);
 * - `owner`: solo el dueño del club (OWNER);
 * - `staff`: cualquier persona del equipo, sin permiso puntual (datos que toda pantalla necesita).
 */
export type Access = Permission | readonly Permission[] | 'owner' | 'staff';

/** Marca del middleware: el chequeo de arranque y los tests leen de acá qué declaró cada ruta. */
export const ACCESS_MARK = Symbol.for('miclub.access');
type Marked = RequestHandler & { [ACCESS_MARK]?: Access };

export function accessOf(handler: unknown): Access | undefined {
  return (handler as Marked | undefined)?.[ACCESS_MARK];
}

const grants = new WeakMap<Request, ReadonlySet<Permission>>();

/** Permisos vigentes de quien llama, leídos de la base en este pedido (nunca del token). */
async function loadGrants(req: Request): Promise<ReadonlySet<Permission>> {
  const cached = grants.get(req);
  if (cached) return cached;
  if (!req.auth || !req.withTenant) throw new UnauthorizedError();
  const { authUserId, organizationId } = req.auth;
  const rows = await req.withTenant((tx) => readPermissions(tx, authUserId, organizationId));
  const set = new Set(rows);
  grants.set(req, set);
  return set;
}

export async function readPermissions(tx: TenantTransaction, authUserId: string, organizationId: string): Promise<Permission[]> {
  const [row] = await tx.$queryRaw<{ permissions: string[] | null }[]>`
    SELECT app_member_permissions(${authUserId}::uuid, ${organizationId}::uuid) AS permissions`;
  return (row?.permissions ?? []).filter(isPermission);
}

/** Mensaje del 403: dice qué permiso falta y a quién pedirlo. */
export function missingMessage(needed: readonly Permission[]): string {
  const names = needed.map((p) => `«${PERMISSION_LABELS[p]}»`).join(' o ');
  return `Te falta el permiso ${names} para hacer esto. Pedíselo al dueño del club.`;
}

export class MissingPermissionError extends HttpError {
  readonly permission: Permission | readonly Permission[];
  constructor(needed: readonly Permission[]) {
    super(403, missingMessage(needed));
    this.permission = needed.length === 1 ? needed[0]! : needed;
  }
}

export function allows(access: Access, role: 'OWNER' | 'ADMIN', granted: ReadonlySet<Permission>): boolean {
  if (role === 'OWNER') return true;
  if (access === 'owner') return false;
  if (access === 'staff') return true;
  return (typeof access === 'string' ? [access] : access).some((p) => granted.has(p));
}

function reject(res: Parameters<RequestHandler>[1], access: Access): void {
  if (access === 'owner') {
    res.status(403).json({ error: 'Solo el dueño del club puede hacer esto' });
    return;
  }
  const needed = typeof access === 'string' ? [access as Permission] : [...(access as readonly Permission[])];
  res.status(403).json({ error: missingMessage(needed), permission: needed.length === 1 ? needed[0] : needed });
}

/**
 * Exige `access` después de `tenantGuard` (que ya validó la sesión y la membresía). Los permisos se
 * leen en cada pedido: sacarle uno a alguien corta lo que está por hacer, con la sesión abierta.
 * Falla cerrado: ante un error al leerlos, no pasa.
 */
export function requireAccess(access: Access): RequestHandler {
  const handler: Marked = (req, res, next) => {
    const role = req.auth?.role;
    if (!role) {
      sendAuthError(res, new UnauthorizedError());
      return;
    }
    const decide = async () => {
      if (access === 'staff' || role === 'OWNER') return new Set<Permission>();
      return loadGrants(req);
    };
    decide().then(
      (granted) => (allows(access, role, granted) ? next() : reject(res, access)),
      (error: unknown) => next(error),
    );
  };
  handler[ACCESS_MARK] = access;
  return handler;
}

/** Para el handler: ¿tiene este permiso? (la ruta dejó pasar con «alguno de» y hay que afinar). */
export async function hasPermission(req: Request, permission: Permission): Promise<boolean> {
  if (req.auth?.role === 'OWNER') return true;
  return (await loadGrants(req)).has(permission);
}

export async function requirePermission(req: Request, permission: Permission): Promise<void> {
  if (!(await hasPermission(req, permission))) throw new MissingPermissionError([permission]);
}
