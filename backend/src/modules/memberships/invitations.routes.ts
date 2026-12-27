import { Router } from 'express';
import { z } from 'zod';
import type { Services } from '../../config/services';
import { conflict, HttpError, notFound } from '../../shared/errors/http-error';
import { asyncHandler } from '../../shared/http/async-handler';
import { serialize, tenantRoute } from '../../shared/http/routes';
import type { SessionAuth } from '../../shared/types/session-auth';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { parseWith } from '../../shared/validation/body';
import { parseUuid } from '../../shared/validation/ids';
import { passwordProblem } from '../auth/password';
import { authenticate } from '../auth/authenticate';
import { hashInvitationToken, invitationLink, newInvitationToken } from './invitation-tokens';
import { permissionList } from './permissions.routes';
import { withRequirements } from './permissions';

const email = z.string('tiene que ser un texto').trim().toLowerCase().max(200).regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, 'no es un email válido');
const staffInvitation = z.object({ email, role: z.enum(['ADMIN']).default('ADMIN'), permissions: permissionList.default([]) });
const memberInvitation = z.object({ email, relation: z.enum(['TITULAR', 'FAMILIAR', 'TUTOR']).default('TITULAR') });
const tokenBody = z.object({ token: z.string().trim().min(20).max(200) });
const acceptBody = tokenBody.extend({
  password: z.string().max(300).optional(),
  name: z.string().trim().max(120).optional(),
});

/** Mismo mensaje para una invitación inexistente, vencida, usada, revocada o de otro mail. */
const invalidInvitation = () => notFound('La invitación no es válida o venció. Pedí una nueva al club.');

type InvitationResult = { status: string; id: string | null };

/**
 * Invitaciones del club (ADR 0002):
 * - el OWNER invita personal administrativo (`/members/invitations`);
 * - el personal administrativo invita a socios, para una persona concreta del padrón
 *   (`/people/:personId/invitations`).
 * El token es de un solo uso, vence y se guarda hasheado. El link se le muestra solo a
 * quien invitó, y solo si el transporte de mail lo permite (`outbox` en desarrollo).
 */
export function createInvitationsRouter(services: Services | undefined, auth?: SessionAuth): Router {
  const router = Router();
  const frontendUrl = () => auth?.frontendUrl ?? services?.frontendUrl ?? 'http://localhost:5173';
  const identity = () => {
    if (!auth?.identity) throw new HttpError(503, 'El servicio no está disponible. Probá de nuevo en un minuto');
    return auth.identity;
  };
  /** Sin transporte de mail no se crea ninguna invitación: quedaría una cuenta pendiente sin link para nadie. */
  const mailReady = () => {
    if (!identity().mailer.available) throw new HttpError(503, 'El envío de mails no está configurado en este entorno');
  };

  // --- Personal administrativo (solo el dueño) ------------------------------

  router.post(
    '/members/invitations',
    tenantRoute(
      auth, 'owner',
      async ({ req, organizationId, authUserId, run, userId }) => {
        mailReady();
        const input = parseWith(staffInvitation, req.body);
        const permissions = withRequirements(input.permissions);
        const { token, hash, expiresAt } = newInvitationToken();
        const result = await run(async (tx) => {
          const [row] = await tx.$queryRaw<InvitationResult[]>`
            SELECT status, id FROM app_create_membership_invitation(
              ${authUserId}::uuid, ${organizationId}::uuid, ${input.email}, ${input.role}, ${hash}, ${expiresAt}, ${permissions}::text[])`;
          return { ...row!, createdBy: await userId(tx), orgName: (await tx.organization.findFirstOrThrow({ where: { id: organizationId }, select: { name: true } })).name };
        });
        if (result.status === 'forbidden') throw new HttpError(403, 'Solo el dueño del club puede hacer esto');
        if (result.status === 'invalid_permission') throw new HttpError(400, 'Permiso desconocido');
        if (result.status === 'already_member') throw conflict('Esa persona ya es parte del club');
        const link = invitationLink(frontendUrl(), token);
        await identity().mailer.send({
          kind: 'invitation-staff', to: input.email, link, expiresAt, organizationId, invitationId: result.id!, createdByUserId: result.createdBy,
          subject: `Te invitaron a administrar ${result.orgName} en MiClub`,
          body: `Te invitaron a sumarte al equipo de ${result.orgName} en MiClub. Abrí este link para elegir tu contraseña (vence en 7 días y sirve una sola vez): ${link}`,
        });
        return { id: result.id, email: input.email, role: input.role, permissions, expiresAt, link: identity().mailer.exposesLinks ? link : null };
      },
      { status: 201 },
    ),
  );

  router.get(
    '/members/invitations',
    tenantRoute(
      auth, 'owner',
      ({ organizationId, run }) =>
        run(async (tx) => ({
          invitations: await tx.membershipInvitation.findMany({
            where: { organizationId, usedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
            orderBy: { createdAt: 'desc' },
            select: { id: true, email: true, role: true, permissions: true, expiresAt: true, createdAt: true },
          }),
        })),
    ),
  );

  router.get(
    '/members/invitations/:id/link',
    tenantRoute(
      auth, 'owner',
      ({ req, organizationId, run, userId }) => invitationLinkFor(
        identity(), organizationId, parseUuid(req.params.id, 'id'), run, userId,
        (tx, id) => tx.membershipInvitation.findFirst({ where: { organizationId, id, usedAt: null, revokedAt: null, expiresAt: { gt: new Date() } }, select: { createdByUserId: true } }),
      ),
    ),
  );

  router.delete(
    '/members/invitations/:id',
    tenantRoute(
      auth, 'owner',
      async ({ req, organizationId, authUserId, run }) => {
        const id = parseUuid(req.params.id, 'id');
        const [row] = await run((tx) => tx.$queryRaw<{ ok: boolean }[]>`
          SELECT app_revoke_invitation(${authUserId}::uuid, ${organizationId}::uuid, 'STAFF', ${id}::uuid) AS ok`);
        if (!row?.ok) throw notFound('Invitación inexistente');
      },
    ),
  );

  // --- Socios: vínculo de una cuenta con una persona del padrón (OWNER o ADMIN) ----

  router.post(
    '/people/:personId/invitations',
    tenantRoute(
      auth, 'people.invite',
      async ({ req, organizationId, authUserId, run, userId }) => {
        const personId = parseUuid(req.params.personId, 'personId');
        mailReady();
        const input = parseWith(memberInvitation, req.body);
        const { token, hash, expiresAt } = newInvitationToken();
        const result = await run(async (tx) => {
          const [row] = await tx.$queryRaw<InvitationResult[]>`
            SELECT status, id FROM app_create_person_invitation(
              ${authUserId}::uuid, ${organizationId}::uuid, ${personId}::uuid, ${input.email}, ${input.relation}, ${hash}, ${expiresAt})`;
          if (row?.status !== 'ok') return { ...row!, createdBy: '', orgName: '', firstName: '' };
          const person = await tx.person.findFirstOrThrow({ where: { organizationId, id: personId }, select: { firstName: true } });
          const org = await tx.organization.findFirstOrThrow({ where: { id: organizationId }, select: { name: true } });
          return { ...row, createdBy: await userId(tx), orgName: org.name, firstName: person.firstName };
        });
        if (result.status === 'forbidden') throw new HttpError(403, 'Sin acceso');
        if (result.status === 'not_found') throw notFound('Socio inexistente');
        const link = invitationLink(frontendUrl(), token);
        await identity().mailer.send({
          kind: 'invitation-member', to: input.email, link, expiresAt, organizationId, invitationId: result.id!, createdByUserId: result.createdBy,
          subject: `${result.orgName} te invita a ver tus cuotas en MiClub`,
          body: `${result.orgName} te invita a ver las cuotas de ${result.firstName} y pagarlas desde MiClub. Abrí este link para elegir tu contraseña (vence en 7 días y sirve una sola vez): ${link}`,
        });
        return { id: result.id, email: input.email, relation: input.relation, expiresAt, link: identity().mailer.exposesLinks ? link : null };
      },
      { status: 201 },
    ),
  );

  router.get(
    '/people/:personId/access',
    tenantRoute(auth, 'people.invite', ({ req, organizationId, run }) => {
      const personId = parseUuid(req.params.personId, 'personId');
      return run(async (tx) => {
        const [links, invitations] = await Promise.all([
          tx.personUserLink.findMany({
            where: { organizationId, personId, revokedAt: null },
            orderBy: { createdAt: 'asc' },
            select: { id: true, relation: true, createdAt: true, invitation: { select: { invitedEmail: true } } },
          }),
          tx.personInvitation.findMany({
            where: { organizationId, personId, usedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
            orderBy: { createdAt: 'desc' },
            select: { id: true, invitedEmail: true, relation: true, expiresAt: true, createdAt: true },
          }),
        ]);
        return {
          links: links.map((l) => ({ id: l.id, relation: l.relation, createdAt: l.createdAt, email: l.invitation?.invitedEmail ?? null })),
          invitations,
        };
      });
    }),
  );

  router.get(
    '/person-invitations/:id/link',
    tenantRoute(auth, 'people.invite', ({ req, organizationId, run, userId }) =>
      invitationLinkFor(
        identity(), organizationId, parseUuid(req.params.id, 'id'), run, userId,
        (tx, id) => tx.personInvitation.findFirst({ where: { organizationId, id, usedAt: null, revokedAt: null, expiresAt: { gt: new Date() } }, select: { createdByUserId: true } }),
      ),
    ),
  );

  router.delete(
    '/person-invitations/:id',
    tenantRoute(auth, 'people.invite', async ({ req, organizationId, authUserId, run }) => {
      const id = parseUuid(req.params.id, 'id');
      const [row] = await run((tx) => tx.$queryRaw<{ ok: boolean }[]>`
        SELECT app_revoke_invitation(${authUserId}::uuid, ${organizationId}::uuid, 'MEMBER', ${id}::uuid) AS ok`);
      if (!row?.ok) throw notFound('Invitación inexistente');
    }),
  );

  router.delete(
    '/person-links/:id',
    tenantRoute(auth, 'people.invite', async ({ req, organizationId, authUserId, run }) => {
      const id = parseUuid(req.params.id, 'id');
      const [row] = await run((tx) => tx.$queryRaw<{ ok: boolean }[]>`
        SELECT app_revoke_person_link(${authUserId}::uuid, ${organizationId}::uuid, ${id}::uuid) AS ok`);
      if (!row?.ok) throw notFound('Vínculo inexistente');
    }),
  );

  return router;
}

/**
 * El link solo se le muestra a quien creó la invitación (y con el permiso de la ruta).
 * Sin transporte `outbox`, el link no existe en ningún lado: no hay nada que mostrar.
 */
async function invitationLinkFor(
  identity: NonNullable<SessionAuth['identity']>,
  organizationId: string,
  id: string,
  run: <T>(fn: (tx: TenantTransaction) => Promise<T>) => Promise<T>,
  userId: (tx: TenantTransaction) => Promise<string>,
  find: (
    tx: TenantTransaction,
    id: string,
  ) => Promise<{ createdByUserId: string } | null>,
) {
  if (!identity.mailer.exposesLinks) throw notFound('Este entorno no guarda los links de invitación');
  const { invitation, me } = await run(async (tx) => ({ invitation: await find(tx, id), me: await userId(tx) }));
  if (!invitation || invitation.createdByUserId !== me) throw notFound('Invitación inexistente');
  const found = await identity.readInvitationLink({ invitationId: id, organizationId, createdByUserId: me });
  if (!found) throw notFound('Invitación inexistente');
  return found;
}

// ---------------------------------------------------------------------------
// Públicas: abrir y aceptar el link. Sin sesión (quien acepta todavía no tiene cuenta).
// ---------------------------------------------------------------------------

export function createPublicInvitationsRouter(auth?: SessionAuth): Router {
  const router = Router();
  if (!auth?.identity) return router;
  const identity = auth.identity;

  /** Por IP y por token (hasheado): ninguno de los dos queda en claro en la base. */
  async function limit(req: { ip?: string }, token: string): Promise<void> {
    const ip = req.ip ?? 'unknown';
    const byIp = await identity.hit(`inv:ip:${ip}`, 60, 20);
    const byToken = await identity.hit(`inv:tk:${hashInvitationToken(token).toString('hex')}`, 600, 10);
    if (!byIp || !byToken) throw new HttpError(429, 'Demasiados intentos. Esperá unos minutos y probá de nuevo.');
  }

  type PreviewRow = { kind: 'STAFF' | 'MEMBER'; organization_name: string; invited_email: string; first_name: string | null };
  const preview = async (token: string): Promise<PreviewRow | null> => {
    const [row] = await auth.runtimeClient.$queryRaw<PreviewRow[]>`
      SELECT kind, organization_name, invited_email, first_name FROM app_invitation_preview(${hashInvitationToken(token)})`;
    return row ?? null;
  };

  router.post(
    '/public/invitations/preview',
    asyncHandler(async (req, res) => {
      const { token } = parseWith(tokenBody, req.body);
      await limit(req, token);
      const row = await preview(token);
      if (!row) throw invalidInvitation();
      const accountExists = (await identity.findUserIdByEmail(row.invited_email)) !== null;
      res.json(serialize({
        kind: row.kind, organizationName: row.organization_name, email: row.invited_email, firstName: row.first_name, accountExists,
      }));
    }),
  );

  router.post(
    '/public/invitations/accept',
    asyncHandler(async (req, res) => {
      const { token, password, name } = parseWith(acceptBody, req.body);
      await limit(req, token);
      const row = await preview(token);
      if (!row) throw invalidInvitation();
      const email = row.invited_email;

      let authUserId = await identity.findUserIdByEmail(email);
      let accountCreated = false;
      if (authUserId) {
        // Ya tiene cuenta: tiene que ingresar con ella. El link solo no alcanza para entrar a una cuenta.
        const current = await authenticate(req, auth).catch(() => null);
        if (!current || current.authUserId !== authUserId) {
          throw new HttpError(401, 'Ya existe una cuenta con ese email. Ingresá con ella y volvé a abrir el link.');
        }
      } else {
        const problem = passwordProblem(password, email);
        if (problem) throw new HttpError(400, problem);
        // Dos aceptaciones simultáneas del mismo link: la que llega segunda choca con el email único.
        // Esa cuenta ya la creó la primera con el mismo link, así que acá el link ya no sirve.
        const created = await identity.createUser({ email, password: password!, name: name || email.split('@')[0]! }).catch(async (error: unknown) => {
          if ((await identity.findUserIdByEmail(email)) !== null) throw invalidInvitation();
          throw error;
        });
        authUserId = created.id;
        accountCreated = true;
      }

      const [accepted] = await auth.runtimeClient.$queryRaw<{ kind: string; organization_id: string }[]>`
        SELECT kind, organization_id FROM app_accept_invitation(${hashInvitationToken(token)}, ${authUserId}::uuid, ${email})`;
      if (!accepted) throw invalidInvitation();
      res.status(201).json({ kind: accepted.kind, organizationId: accepted.organization_id, accountCreated, email });
    }),
  );

  return router;
}

