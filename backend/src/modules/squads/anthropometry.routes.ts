import type { Router } from 'express';
import { z } from 'zod';
import { tenantRoute } from '../../shared/http/routes';
import type { SessionAuth } from '../../shared/types/session-auth';
import { dateOnly, parseWith, uuid } from '../../shared/validation/body';
import { parseUuid } from '../../shared/validation/ids';
import { playerAnthropometry, recordAnthropometry, SITE_KEYS, SITES, type Site, type SiteValues, voidAnthropometry } from './anthropometry.service';
import { scopeOf } from './matches.routes';

const site = (key: Site) => {
  const [min, max] = SITES[key];
  return z.number().int('no es válido').min(min, 'está fuera de lo posible').max(max, 'está fuera de lo posible').nullish().transform((v) => v ?? null);
};
const session = z.object({
  requestId: uuid, measuredOn: dateOnly,
  // Estricto: una medida con el nombre mal escrito se rechaza, no se pierde en silencio.
  values: z.strictObject(Object.fromEntries(SITE_KEYS.map((k) => [k, site(k)]))).transform((v) => v as SiteValues),
});

export function anthropometryRoutes(router: Router, auth?: SessionAuth): void {
  router.get('/squads/players/:id/anthropometry', tenantRoute(auth, 'anthropometry.manage', (ctx) => {
    const id = parseUuid(ctx.req.params.id, 'id');
    return ctx.run(async (tx) => playerAnthropometry(tx, ctx.organizationId, await scopeOf(ctx, tx), id));
  }));

  router.post('/squads/players/:id/anthropometry', tenantRoute(auth, 'anthropometry.manage', (ctx) => {
    const id = parseUuid(ctx.req.params.id, 'id');
    const { measuredOn, values, requestId } = parseWith(session, ctx.req.body);
    return ctx.run(async (tx) => recordAnthropometry(tx, ctx.organizationId, await scopeOf(ctx, tx), id, measuredOn, values, await ctx.userId(tx), requestId));
  }, { status: 201 }));

  router.delete('/anthropometry/:id', tenantRoute(auth, 'anthropometry.manage', (ctx) => {
    const id = parseUuid(ctx.req.params.id, 'id');
    return ctx.run(async (tx) => {
      await voidAnthropometry(tx, ctx.organizationId, await scopeOf(ctx, tx), id, await ctx.userId(tx));
      return { ok: true };
    });
  }));
}
