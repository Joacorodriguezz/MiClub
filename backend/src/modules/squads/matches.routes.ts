import type { Router } from 'express';
import { z } from 'zod';
import { type RouteContext, tenantRoute } from '../../shared/http/routes';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import type { SessionAuth } from '../../shared/types/session-auth';
import { dateOnly, optionalText, parseWith, text, uuid } from '../../shared/validation/body';
import { parseUuid } from '../../shared/validation/ids';
import {
  createMatch, getMatch, getMatchRules, listMatches, playerMatches, saveMatch, setMatchRules, voidMatch,
} from './matches.service';
import { squadScope } from './squads.service';

export const scopeOf = async ({ req, organizationId, userId }: RouteContext, tx: TenantTransaction) =>
  squadScope(tx, organizationId, { role: req.auth!.role, userId: await userId(tx) });

const whole = (min: number, max: number) => z.number().int('tiene que ser un número entero').min(min).max(max).nullish().transform((v) => v ?? null);
export const squad = z.object({ leagueId: uuid, category: optionalText(80).transform((v) => v ?? null) });
const year = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() });
const rules = z.object({ minutes: whole(1, 300), starters: whole(1, 30), maxSubstitutions: whole(0, 100), reentry: z.boolean() });
const data = rules.extend({
  playedOn: dateOnly, opponent: text(80), venue: z.enum(['HOME', 'AWAY', 'NEUTRAL']), ownScore: whole(0, 999), opponentScore: whole(0, 999),
});
const bothScores = (d: { ownScore: number | null; opponentScore: number | null }) => (d.ownScore === null) === (d.opponentScore === null);
const SCORES = { message: 'completá los dos números, o ninguno', path: ['ownScore'] };
const newMatch = data.extend({ ...squad.shape, requestId: uuid.nullish().transform((v) => v ?? null) }).refine(bothScores, SCORES);
const savedMatch = data.extend({
  version: z.number().int().min(1),
  players: z.array(z.object({ personId: uuid, starter: z.boolean(), manualMinutes: whole(0, 300) })).max(60),
  substitutions: z.array(z.object({ minute: whole(0, 300), outPersonId: uuid, inPersonId: uuid })).max(100),
}).refine(bothScores, SCORES);

/** Partidos de los planteles. El permiso abre la ruta; de qué planteles, lo dice el alcance de cada quien. */
export function matchRoutes(router: Router, auth?: SessionAuth): void {
  router.get('/squads/matches', tenantRoute(auth, 'squad.view', (ctx) => {
    const filter = parseWith(squad.extend(year.shape), ctx.req.query);
    return ctx.run(async (tx) => listMatches(tx, ctx.organizationId, await scopeOf(ctx, tx), filter, filter.year));
  }));

  router.post('/squads/matches', tenantRoute(auth, 'matches.edit', (ctx) => {
    const { leagueId, category, requestId, ...match } = parseWith(newMatch, ctx.req.body);
    return ctx.run(async (tx) => createMatch(tx, ctx.organizationId, await scopeOf(ctx, tx), { leagueId, category }, match, await ctx.userId(tx), requestId));
  }, { status: 201 }));

  router.get('/squads/players/:id/matches', tenantRoute(auth, 'squad.view', (ctx) => {
    const id = parseUuid(ctx.req.params.id, 'id');
    const filter = parseWith(year, ctx.req.query);
    return ctx.run(async (tx) => playerMatches(tx, ctx.organizationId, await scopeOf(ctx, tx), id, filter.year));
  }));

  router.get('/matches/:id', tenantRoute(auth, 'squad.view', (ctx) => {
    const id = parseUuid(ctx.req.params.id, 'id');
    return ctx.run(async (tx) => getMatch(tx, ctx.organizationId, await scopeOf(ctx, tx), id));
  }));

  router.put('/matches/:id', tenantRoute(auth, 'matches.edit', (ctx) => {
    const id = parseUuid(ctx.req.params.id, 'id');
    const { version, players, substitutions, ...match } = parseWith(savedMatch, ctx.req.body);
    return ctx.run(async (tx) => {
      const scope = await scopeOf(ctx, tx);
      await saveMatch(tx, ctx.organizationId, scope, id, version, match, { players, substitutions }, await ctx.userId(tx));
      return getMatch(tx, ctx.organizationId, scope, id);
    });
  }));

  router.delete('/matches/:id', tenantRoute(auth, 'matches.edit', (ctx) => {
    const id = parseUuid(ctx.req.params.id, 'id');
    return ctx.run(async (tx) => {
      await voidMatch(tx, ctx.organizationId, await scopeOf(ctx, tx), id, await ctx.userId(tx));
      return { ok: true };
    });
  }));

  router.get('/disciplines/:id/match-rules', tenantRoute(auth, 'pricing.manage', ({ req, organizationId, run }) => {
    const id = parseUuid(req.params.id, 'id');
    return run((tx) => getMatchRules(tx, organizationId, id));
  }));

  router.put('/disciplines/:id/match-rules', tenantRoute(auth, 'pricing.manage', ({ req, organizationId, run, userId }) => {
    const id = parseUuid(req.params.id, 'id');
    const input = parseWith(rules, req.body);
    return run(async (tx) => {
      await setMatchRules(tx, organizationId, id, input, await userId(tx));
      return getMatchRules(tx, organizationId, id);
    });
  }));
}
