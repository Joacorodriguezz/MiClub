import type { PrismaClient } from '@prisma/client';
import { Router, type Request, type Response } from 'express';
import type { JWTVerifyGetKey } from 'jose';
import { readAuthConfig, verifyAccessToken } from './accessToken';
import { AuthUnavailableError, UnauthorizedError } from './errors';
import { readBearerToken, requireTenant, sendAuthError } from './requireTenant';
import type { MembershipRoleName } from './membership';

export type SessionAuth = {
  runtimeClient: PrismaClient;
  /** Claves para validar el JWT. Sin esto, el JWKS público del proyecto Supabase. */
  keys?: JWTVerifyGetKey;
};

type UserOrganizationRow = { organization_id: string; organization_name: string; role: string };

/**
 * `GET /session` confirma el token y la membresía.
 * La respuesta es el id de la organización y el rol. No incluye email.
 *
 * `GET /session/organizaciones` lista solo los clubes del usuario del token
 * (sin `X-Organization-Id`: el usuario todavía no eligió club).
 */
export function createSessionRouter(auth?: SessionAuth): Router {
  const router = Router();

  if (!auth) {
    router.get('/session', (_req, res) => {
      res.status(503).json({ error: 'Auth no configurada' });
    });
    router.get('/session/organizaciones', (_req, res) => {
      res.status(503).json({ error: 'Auth no configurada' });
    });
    return router;
  }

  router.get('/session', requireTenant(auth.runtimeClient, auth.keys), async (req, res) => {
    const organizationId = req.auth?.organizationId;
    const run = req.withTenant;
    if (!organizationId || !run || !req.auth) {
      res.status(500).json({ error: 'Internal Server Error' });
      return;
    }

    try {
      const orgs = await run((tx) => tx.organization.findMany({ select: { id: true } }));
      const foreign = orgs.some((org) => org.id !== organizationId);
      const own = orgs.filter((org) => org.id === organizationId);
      if (foreign || own.length !== 1) {
        res.status(403).json({ error: 'Sin acceso' });
        return;
      }
      res.status(200).json({ organizationId: own[0]?.id, role: req.auth.role });
    } catch (error) {
      sendAuthError(res, error);
    }
  });

  router.get('/session/organizaciones', (req, res) => {
    listUserOrganizations(auth, req, res).catch((error: unknown) => sendAuthError(res, error));
  });

  return router;
}

async function listUserOrganizations(auth: SessionAuth, req: Request, res: Response): Promise<void> {
  const config = readAuthConfig(process.env, auth.keys);
  if (!config) {
    throw new AuthUnavailableError();
  }
  const token = readBearerToken(req.header('authorization'));
  if (!token) {
    throw new UnauthorizedError();
  }
  const { authUserId } = await verifyAccessToken(token, config);

  const rows = await auth.runtimeClient.$queryRaw<UserOrganizationRow[]>`
    SELECT organization_id, organization_name, role FROM app_user_memberships(CAST(${authUserId} AS uuid))
  `;
  const organizations = rows
    .filter((row) => row.role === 'OWNER' || row.role === 'ADMIN')
    .map((row) => ({
      id: row.organization_id,
      name: row.organization_name,
      role: row.role as MembershipRoleName,
    }));
  res.status(200).json({ organizations });
}
