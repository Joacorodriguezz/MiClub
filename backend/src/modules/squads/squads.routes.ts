import { Router } from 'express';
import { z } from 'zod';
import { tenantRoute } from '../../shared/http/routes';
import type { SessionAuth } from '../../shared/types/session-auth';
import { parseWith } from '../../shared/validation/body';
import { parseUuid } from '../../shared/validation/ids';
import { anthropometryRoutes } from './anthropometry.routes';
import { measurementRoutes } from './measurements.routes';
import { matchRoutes, scopeOf, squad } from './matches.routes';
import { listPlayers, listSquads, memberSquads, setMemberSquads } from './squads.service';

const assignment = z.object({ squads: z.array(squad).max(200) });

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

  matchRoutes(router, auth);
  measurementRoutes(router, auth);
  anthropometryRoutes(router, auth);
  return router;
}
