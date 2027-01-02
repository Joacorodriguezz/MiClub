import { Router } from 'express';
import { z } from 'zod';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { type RouteContext, tenantRoute } from '../../shared/http/routes';
import type { SessionAuth } from '../../shared/types/session-auth';
import { optionalText, parseWith, uuid } from '../../shared/validation/body';
import { parseUuid } from '../../shared/validation/ids';
import { listPlayers, listSquads, memberSquads, setMemberSquads, squadScope } from './squads.service';

const squad = z.object({ leagueId: uuid, category: optionalText(80).transform((v) => v ?? null) });
const assignment = z.object({ squads: z.array(squad).max(200) });

export const scopeOf = async ({ req, organizationId, userId }: RouteContext, tx: TenantTransaction) =>
  squadScope(tx, organizationId, { role: req.auth!.role, userId: await userId(tx) });

/** Planteles para directores técnicos: cada uno ve los que le asignó el dueño. */
export function createSquadsRouter(auth?: SessionAuth): Router {
  const router = Router();

  router.get('/squads', tenantRoute(auth, 'squad.view', (ctx) =>
    ctx.run(async (tx) => ({ squads: await listSquads(tx, ctx.organizationId, await scopeOf(ctx, tx)) }))));

  router.get('/squads/players', tenantRoute(auth, 'squad.view', (ctx) => {
    const filter = parseWith(squad, ctx.req.query);
    return ctx.run(async (tx) => ({ players: await listPlayers(tx, ctx.organizationId, await scopeOf(ctx, tx), filter) }));
  }));

  router.get('/members/:id/squads', tenantRoute(auth, 'owner', ({ req, organizationId, run }) => {
    const id = parseUuid(req.params.id, 'id');
    return run(async (tx) => ({ squads: await memberSquads(tx, organizationId, id) }));
  }));

  router.put('/members/:id/squads', tenantRoute(auth, 'owner', ({ req, organizationId, authUserId, run }) => {
    const id = parseUuid(req.params.id, 'id');
    const { squads } = parseWith(assignment, req.body);
    return run(async (tx) => {
      await setMemberSquads(tx, organizationId, authUserId, id, squads);
      return { squads: await memberSquads(tx, organizationId, id) };
    });
  }));

  return router;
}
