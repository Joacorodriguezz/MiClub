import { Router } from 'express';
import { z } from 'zod';
import { badRequest, HttpError, notFound } from '../../shared/errors/http-error';
import { tenantRoute } from '../../shared/http/routes';
import type { SessionAuth } from '../../shared/types/session-auth';
import { parseWith } from '../../shared/validation/body';
import { parseUuid } from '../../shared/validation/ids';
import { readPermissions } from './access';
import { getCollectionRules } from '../finance/collection-rules.service';
import { PERMISSION_KEYS, PERMISSION_LABELS, PERMISSION_TEMPLATES, PERMISSIONS, withRequirements } from './permissions';

/** Lo que la persona puede hacer. Las claves siempre salen del catálogo. */
export const permissionList = z.array(z.enum(PERMISSION_KEYS, 'permiso desconocido')).max(PERMISSION_KEYS.length);

const assignment = z.object({ permissions: permissionList });

/**
 * Permisos de cada persona del equipo. Solo el dueño asigna, y lo hace una función de la base
 * (`app_set_member_permissions`): nadie se los da a sí mismo, ningún administrativo toca al dueño
 * y todo cambio queda en la auditoría con quién, cuándo y qué.
 */
export function createPermissionsRouter(auth?: SessionAuth): Router {
  const router = Router();

  /** Rol y permisos de quien llama, para que la pantalla muestre u oculte. Se leen en cada pedido. */
  router.get(
    '/access',
    tenantRoute(auth, 'staff', async ({ req, organizationId, authUserId, run }) => ({
      role: req.auth!.role,
      ...(await run(async (tx) => {
        const permissions = await readPermissions(tx, authUserId, organizationId);
        return {
          permissions,
          // Cantidad para el menú. Null para quien no las concilia.
          pendingTransfers: permissions.includes('transfers.reconcile')
            ? await tx.transfer.count({ where: { organizationId, status: 'PENDING' } }) : null,
          transfersEnabled: (await getCollectionRules(tx, organizationId)).transfersEnabled,
        };
      })),
      // Para decir qué permiso falta con su nombre, sin repetir el catálogo en la pantalla.
      labels: PERMISSION_LABELS,
    })),
  );

  router.get(
    '/permissions/catalog',
    tenantRoute(auth, 'owner', async () => ({ permissions: PERMISSIONS, templates: PERMISSION_TEMPLATES })),
  );

  router.put(
    '/members/:id/permissions',
    tenantRoute(auth, 'owner', async ({ req, organizationId, authUserId, run }) => {
      const membershipId = parseUuid(req.params.id, 'id');
      const permissions = withRequirements(parseWith(assignment, req.body).permissions);
      const result = await run(async (tx) => {
        const [row] = await tx.$queryRaw<{ result: string }[]>`
          SELECT app_set_member_permissions(${authUserId}::uuid, ${organizationId}::uuid, ${membershipId}::uuid, ${permissions}::text[]) AS result`;
        return row?.result;
      });
      switch (result) {
        case 'ok': return { id: membershipId, permissions };
        case 'not_found': throw notFound('Miembro inexistente');
        case 'self': throw new HttpError(403, 'No podés cambiar tus propios permisos');
        case 'target_is_owner': throw new HttpError(403, 'El dueño del club tiene todos los permisos');
        case 'invalid_permission': throw badRequest('Permiso desconocido');
        default: throw new HttpError(403, 'Solo el dueño del club puede hacer esto');
      }
    }),
  );

  return router;
}
