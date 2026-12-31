import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { withTenant } from '../../infrastructure/database/tenant';
import { badRequest, HttpError, notFound } from '../../shared/errors/http-error';
import { asyncHandler } from '../../shared/http/async-handler';
import { tenantRoute } from '../../shared/http/routes';
import { normalizeText } from '../../shared/utils/text';
import { parseWith, text, uuid } from '../../shared/validation/body';
import { parseUuid } from '../../shared/validation/ids';
import { audit } from '../audit/audit.service';
import { EMISSION_MARK } from '../finance/emission-marks';
import { getUser, requireUser } from '../auth/requireUser';
import type { SessionAuth } from '../../shared/types/session-auth';
import { PERMISSION_KEYS } from '../memberships/permissions';
import { getTransferDetails, saveTransferDetails, transferDetailsBody } from './transfer-details';

/** Registros del equipo y de la configuración: solo los ve quien tiene «Configuración del club». */
const STAFF_AUDIT_ENTITIES = ['membership', 'membership_permissions', 'membership_invitation', 'organization', 'payment_integration', 'transfer_details'] as const;

function withoutCardCode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutCardCode);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'cardCode').map(([key, nested]) => [key, withoutCardCode(nested)]));
  }
  return value;
}

const color = z.string().trim().toLowerCase().regex(/^#[0-9a-f]{6}$/, 'El color no es válido');
const newOrganization = z.object({ name: text(120), color: color.optional(), secondaryColor: color.nullish() });
const settings = z.object({ name: text(120).optional(), dueDay: z.number().int().min(1).max(28).optional(), color: color.optional(), secondaryColor: color.nullish(), cardValidWithDebt: z.boolean().optional() });
const auditPage = z.object({ cursor: uuid.optional(), limit: z.coerce.number().int().min(1).max(200).default(100) });
const newMember = z.object({ email: text(200), role: z.enum(['OWNER', 'ADMIN']).default('ADMIN') });

const slugOf = (name: string) =>
  `${normalizeText(name).replace(/ /g, '-').slice(0, 40) || 'club'}-${randomBytes(3).toString('hex')}`;

export function createOrganizationsRouter(auth?: SessionAuth): Router {
  const router = Router();

  router.get(
    '/me/organizations',
    requireUser(auth),
    asyncHandler(async (req, res) => {
      const { authUserId, email } = getUser(req);
      const client = auth!.runtimeClient;
      // Deja al usuario registrado: así un dueño puede sumarlo por email a su club.
      await client.$queryRaw`SELECT app_ensure_user(${authUserId}::uuid, ${email}) AS id`;
      const organizations = await client.$queryRaw`SELECT id, name, role, color, secondary_color AS "secondaryColor" FROM app_my_organizations(${authUserId}::uuid)`;
      res.json({ organizations });
    }),
  );

  router.post(
    '/organizations',
    requireUser(auth),
    asyncHandler(async (req, res) => {
      const { authUserId, email } = getUser(req);
      const { name, color, secondaryColor } = parseWith(newOrganization, req.body);
      const rows = await auth!.runtimeClient.$queryRaw<{ id: string }[]>`
        SELECT app_create_organization(${authUserId}::uuid, ${email}, ${name}, ${slugOf(name)}) AS id`;
      const id = rows[0]!.id;
      if (color || secondaryColor) {
        await withTenant(id, (tx) => tx.organization.update({ where: { id }, data: { color, secondaryColor } }), auth!.runtimeClient);
      }
      res.status(201).json({ id, name, role: 'OWNER', color: color ?? null, secondaryColor: secondaryColor ?? null });
    }),
  );

  router.get(
    '/organization',
    tenantRoute(auth, 'staff', ({ organizationId, run }) =>
      run((tx) =>
        tx.organization.findFirstOrThrow({
          where: { id: organizationId },
          select: { id: true, name: true, dueDay: true, color: true, secondaryColor: true, cardValidWithDebt: true },
        }),
      ),
    ),
  );

  router.patch(
    '/organization',
    tenantRoute(
      auth, 'club.settings',
      ({ req, organizationId, run, userId }) => {
        const data = parseWith(settings, req.body);
        return run(async (tx) => {
          const select = { id: true, name: true, dueDay: true, color: true, secondaryColor: true, cardValidWithDebt: true };
          const before = await tx.organization.findFirstOrThrow({ where: { id: organizationId }, select });
          const after = await tx.organization.update({ where: { id: organizationId }, data, select });
          await audit(tx, organizationId, {
            userId: await userId(tx), entity: 'organization', entityId: organizationId, action: 'update', before, after,
          });
          return after;
        });
      },
    ),
  );

  // A dónde transfieren los socios. Lo ve el equipo; lo cambia solo el dueño, porque define a dónde va la plata.
  router.get(
    '/transfer-details',
    tenantRoute(auth, 'staff', async ({ organizationId, run }) => ({ transfer: await run((tx) => getTransferDetails(tx, organizationId)) })),
  );
  router.put(
    '/transfer-details',
    tenantRoute(auth, 'owner', async ({ req, organizationId, run, userId }) => {
      const data = parseWith(transferDetailsBody, req.body);
      return { transfer: await run(async (tx) => saveTransferDetails(tx, organizationId, await userId(tx), data)) };
    }),
  );

  router.get(
    '/members',
    tenantRoute(auth, 'owner', async ({ organizationId, authUserId, run }) => ({
      members: await run(async (tx) => {
        const rows = await tx.organizationMembership.findMany({
          where: { organizationId, deletedAt: null },
          orderBy: { createdAt: 'asc' },
          select: {
            id: true, role: true, user: { select: { email: true, authUserId: true } },
            permissions: { where: { revokedAt: null }, select: { permission: true } },
          },
        });
        // El dueño tiene todo siempre: no se lista por casillas.
        return rows.map((m) => ({
          id: m.id, role: m.role, email: m.user.email, self: m.user.authUserId === authUserId,
          permissions: m.role === 'OWNER' ? [...PERMISSION_KEYS] : m.permissions.map((p) => p.permission).sort(),
        }));
      }),
    })),
  );

  router.post(
    '/members',
    tenantRoute(
      auth, 'owner',
      async ({ req, organizationId, authUserId, run, userId }) => {
        const { email, role } = parseWith(newMember, req.body);
        await run(async (tx) => {
          const [row] = await tx.$queryRaw<{ added: boolean }[]>`
            SELECT app_add_member(${authUserId}::uuid, ${organizationId}::uuid, ${email}, ${role}) AS added`;
          if (!row?.added) {
            throw notFound('No hay una cuenta con ese email. Pedile que se registre e ingrese una vez, y volvé a intentar');
          }
          const member = await tx.organizationMembership.findFirstOrThrow({
            where: { organizationId, user: { email: email.toLowerCase() } },
          });
          await audit(tx, organizationId, {
            userId: await userId(tx), entity: 'membership', entityId: member.id, action: 'add', after: { role: member.role },
          });
        });
      },
      { status: 201 },
    ),
  );

  router.delete(
    '/members/:id',
    tenantRoute(
      auth, 'owner',
      ({ req, organizationId, authUserId, run, userId }) => {
        const id = parseUuid(req.params.id, 'id');
        return run(async (tx) => {
          // La baja es una función de la base: solo un OWNER del club puede, y no puede dejarlo sin dueño.
          const [row] = await tx.$queryRaw<{ result: string }[]>`
            SELECT app_remove_member(${authUserId}::uuid, ${organizationId}::uuid, ${id}::uuid) AS result`;
          if (row?.result === 'not_found') throw notFound('Miembro inexistente');
          if (row?.result === 'last_owner') throw badRequest('El club no puede quedarse sin dueño');
          if (row?.result !== 'ok') throw new HttpError(403, 'Solo el dueño del club puede hacer esto');
          await audit(tx, organizationId, { userId: await userId(tx), entity: 'membership', entityId: id, action: 'remove' });
        });
      },
    ),
  );

  router.get(
    '/audit-logs',
    tenantRoute(auth, ['club.settings', 'finance.view'], async ({ req, organizationId, run, can }) => {
      const { cursor, limit } = parseWith(auditPage, req.query);
      // «Ver deudas y pagos» alcanza para la actividad, no para el detalle del equipo ni de los permisos:
      // sin «Configuración del club» no se listan esos registros ni los datos de antes y después.
      const full = await can('club.settings');
      return run(async (tx) => {
        const rows = await tx.auditLog.findMany({
          // La marca de fin de emisión es interna: no es actividad de nadie.
          where: { organizationId, action: { not: EMISSION_MARK }, ...(full ? {} : { entity: { notIn: [...STAFF_AUDIT_ENTITIES] } }) },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          take: limit + 1,
          include: { user: { select: { email: true } } },
        });
        const page = rows.slice(0, limit);
        return {
          entries: page.map((r) => ({
            id: r.id, at: r.createdAt, by: r.user?.email ?? null, entity: r.entity, entityId: r.entityId,
            action: r.action, ...(full ? { before: withoutCardCode(r.before), after: withoutCardCode(r.after) } : {}),
          })),
          nextCursor: rows.length > limit ? page.at(-1)!.id : null,
        };
      });
    }),
  );

  return router;
}

