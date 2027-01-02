import type { Router } from 'express';
import { z } from 'zod';
import { tenantRoute } from '../../shared/http/routes';
import type { SessionAuth } from '../../shared/types/session-auth';
import { dateOnly, parseWith, uuid } from '../../shared/validation/body';
import { parseUuid } from '../../shared/validation/ids';
import { scopeOf, squad } from './matches.routes';
import { latestMeasurements, playerMeasurements, recordMeasurements, voidMeasurement } from './measurements.service';

/** Milímetros y gramos, enteros. Los topes frenan un error de tipeo, no opinan sobre el cuerpo de nadie. */
const between = (min: number, max: number, message: string) => z.number().int('no es válido').min(min, message).max(max, message).nullish().transform((v) => v ?? null);
const row = z.object({ personId: uuid, heightMm: between(500, 2500, 'va entre 50 y 250 cm'), weightG: between(5_000, 300_000, 'va entre 5 y 300 kg') })
  .refine((r) => r.heightMm !== null || r.weightG !== null, { message: 'cargá la estatura o el peso', path: ['heightMm'] });
const batch = squad.extend({ requestId: uuid.nullish().transform((v) => v ?? null), measuredOn: dateOnly, rows: z.array(row).min(1, 'cargá al menos una medición').max(200) });

export function measurementRoutes(router: Router, auth?: SessionAuth): void {
  router.get('/squads/measurements', tenantRoute(auth, 'measurements.manage', (ctx) => {
    const filter = parseWith(squad, ctx.req.query);
    return ctx.run(async (tx) => ({ players: await latestMeasurements(tx, ctx.organizationId, await scopeOf(ctx, tx), filter) }));
  }));

  router.post('/squads/measurements', tenantRoute(auth, 'measurements.manage', (ctx) => {
    const { leagueId, category, measuredOn, rows, requestId } = parseWith(batch, ctx.req.body);
    return ctx.run(async (tx) => recordMeasurements(tx, ctx.organizationId, await scopeOf(ctx, tx), { leagueId, category }, measuredOn, rows, await ctx.userId(tx), requestId));
  }, { status: 201 }));

  router.get('/squads/players/:id/measurements', tenantRoute(auth, 'measurements.manage', (ctx) => {
    const id = parseUuid(ctx.req.params.id, 'id');
    return ctx.run(async (tx) => playerMeasurements(tx, ctx.organizationId, await scopeOf(ctx, tx), id));
  }));

  router.delete('/measurements/:id', tenantRoute(auth, 'measurements.manage', (ctx) => {
    const id = parseUuid(ctx.req.params.id, 'id');
    return ctx.run(async (tx) => {
      await voidMeasurement(tx, ctx.organizationId, await scopeOf(ctx, tx), id, await ctx.userId(tx));
      return { ok: true };
    });
  }));
}
