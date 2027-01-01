import { Router } from 'express';
import { z } from 'zod';
import { tenantRoute } from '../../shared/http/routes';
import { formatDateOnly } from '../../shared/utils/dates';
import { optionalDate, parseWith, text, uuid } from '../../shared/validation/body';
import { parseUuid } from '../../shared/validation/ids';
import type { SessionAuth } from '../../shared/types/session-auth';
import {
  clearCategoryException, endEnrollment, enroll, listPersonEnrollments, setCategoryException, updateEnrollmentPosition,
} from './enrollments.service';
import {
  addEquivalence, confirmEquivalences, copyEquivalences, createDiscipline, createLeague, createSeason,
  listDisciplines, listEquivalences, listSeasons, removeEquivalence, reopenEquivalences, updateDiscipline,
  updateEquivalence, updateLeague, updateSeason,
} from './sports.service';
import { copyCategoryExceptions, seasonChangeWarnings } from './season-change.service';

const year = z.number('tiene que ser un año').int().min(2000).max(2100);
const birthYear = z.number('tiene que ser un año de nacimiento').int().min(1900).max(2100);
const nameInput = z.object({ name: text(80) });
const changes = z.object({ name: text(80).optional(), active: z.boolean().optional() });
const season = z.object({ year, startsOn: optionalDate, endsOn: optionalDate });
const seasonChanges = z.object({ startsOn: optionalDate, endsOn: optionalDate });
const equivalence = z.object({ seasonId: uuid, name: text(80), birthYearFrom: birthYear, birthYearTo: birthYear });
const equivalenceChanges = z.object({ name: text(80).optional(), birthYearFrom: birthYear.optional(), birthYearTo: birthYear.optional() });
const seasonRef = z.object({ seasonId: uuid });
const copy = z.object({ fromSeasonId: uuid, toSeasonId: uuid, shiftYears: z.number().int().min(-50).max(50).optional() });
const enrollment = z.object({ disciplineId: uuid, leagueId: uuid, startedOn: optionalDate, position: z.string().trim().max(80).nullish() });
const position = z.object({ position: z.string().trim().max(80).nullish() });
const end = z.object({ endedOn: optionalDate });
const exception = z.object({ equivalenceId: uuid, reason: text(500) });
const copyExceptions = z.object({ toSeasonId: uuid, enrollmentIds: z.array(uuid).min(1).max(500).optional() });

const serializeEnrollment = (e: {
  id: string; personId: string; disciplineId: string; leagueId: string; startedOn: Date; endedOn: Date | null;
  exceptionEquivalenceId: string | null; exceptionReason: string | null; position: string | null;
}) => ({
  id: e.id, personId: e.personId, disciplineId: e.disciplineId, leagueId: e.leagueId,
  startedOn: formatDateOnly(e.startedOn), endedOn: e.endedOn && formatDateOnly(e.endedOn),
  exceptionEquivalenceId: e.exceptionEquivalenceId, exceptionReason: e.exceptionReason,
  position: e.position,
});

/**
 * Disciplinas, ligas, temporadas, tablas de equivalencias e inscripciones. La categoría deportiva
 * nunca se escribe: sale de la fecha de nacimiento, la liga y la temporada.
 */
export function createSportsRouter(auth?: SessionAuth): Router {
  const router = Router();

  router.get('/disciplines', tenantRoute(auth, 'members.view', async ({ organizationId, run }) => ({
    disciplines: await run((tx) => listDisciplines(tx, organizationId)),
  })));

  router.post('/disciplines', tenantRoute(auth, 'pricing.manage', ({ req, organizationId, run, userId }) => {
    const { name } = parseWith(nameInput, req.body);
    return run(async (tx) => {
      const d = await createDiscipline(tx, organizationId, name, await userId(tx));
      return { id: d.id, name: d.name };
    });
  }, { status: 201 }));

  router.patch('/disciplines/:id', tenantRoute(auth, 'pricing.manage', ({ req, organizationId, run, userId }) => {
    const id = parseUuid(req.params.id, 'id');
    const input = parseWith(changes, req.body);
    return run(async (tx) => {
      const d = await updateDiscipline(tx, organizationId, id, input, await userId(tx));
      return { id: d.id, name: d.name };
    });
  }));

  router.post('/disciplines/:id/leagues', tenantRoute(auth, 'pricing.manage', ({ req, organizationId, run, userId }) => {
    const id = parseUuid(req.params.id, 'id');
    const { name } = parseWith(nameInput, req.body);
    return run(async (tx) => {
      const l = await createLeague(tx, organizationId, id, name, await userId(tx));
      return { id: l.id, name: l.name };
    });
  }, { status: 201 }));

  router.patch('/leagues/:id', tenantRoute(auth, 'pricing.manage', ({ req, organizationId, run, userId }) => {
    const id = parseUuid(req.params.id, 'id');
    const input = parseWith(changes, req.body);
    return run(async (tx) => {
      const l = await updateLeague(tx, organizationId, id, input, await userId(tx));
      return { id: l.id, name: l.name };
    });
  }));

  router.get('/seasons', tenantRoute(auth, 'members.view', async ({ organizationId, run }) => ({
    seasons: await run((tx) => listSeasons(tx, organizationId)),
  })));

  router.post('/seasons', tenantRoute(auth, 'pricing.manage', ({ req, organizationId, run, userId }) => {
    const input = parseWith(season, req.body);
    return run(async (tx) => createSeason(tx, organizationId, input, await userId(tx)));
  }, { status: 201 }));

  router.patch('/seasons/:id', tenantRoute(auth, 'pricing.manage', ({ req, organizationId, run, userId }) => {
    const id = parseUuid(req.params.id, 'id');
    const input = parseWith(seasonChanges, req.body);
    return run(async (tx) => updateSeason(tx, organizationId, id, { startsOn: input.startsOn ?? undefined, endsOn: input.endsOn ?? undefined }, await userId(tx)));
  }));

  // Tabla de equivalencias de una liga en una temporada.
  router.get('/leagues/:id/equivalences', tenantRoute(auth, 'members.view', ({ req, organizationId, run }) => {
    const id = parseUuid(req.params.id, 'id');
    const { seasonId } = parseWith(seasonRef, req.query);
    return run((tx) => listEquivalences(tx, organizationId, id, seasonId));
  }));

  router.post('/leagues/:id/equivalences', tenantRoute(auth, 'pricing.manage', ({ req, organizationId, run, userId }) => {
    const id = parseUuid(req.params.id, 'id');
    const { seasonId, ...input } = parseWith(equivalence, req.body);
    return run(async (tx) => addEquivalence(tx, organizationId, id, seasonId, input, await userId(tx)));
  }, { status: 201 }));

  // Cambio de temporada: la tabla anterior corrida un año, como borrador para revisar y confirmar.
  router.post('/leagues/:id/equivalences/copy', tenantRoute(auth, 'pricing.manage', ({ req, organizationId, run, userId }) => {
    const id = parseUuid(req.params.id, 'id');
    const input = parseWith(copy, req.body);
    return run(async (tx) => copyEquivalences(tx, organizationId, id, input, await userId(tx)));
  }, { status: 201 }));

  router.post('/leagues/:id/equivalences/confirm', tenantRoute(auth, 'pricing.manage', ({ req, organizationId, run, userId }) => {
    const id = parseUuid(req.params.id, 'id');
    const { seasonId } = parseWith(seasonRef, req.body);
    // Al confirmar se avisa qué socios quedan sin categoría y cuáles tenían una excepción manual que ya no rige.
    return run(async (tx) => {
      const table = await confirmEquivalences(tx, organizationId, id, seasonId, await userId(tx));
      return { ...table, warnings: await seasonChangeWarnings(tx, organizationId, id, seasonId) };
    });
  }));

  router.post('/leagues/:id/equivalences/copy-exceptions', tenantRoute(auth, 'pricing.manage', ({ req, organizationId, run, userId }) => {
    const id = parseUuid(req.params.id, 'id');
    const input = parseWith(copyExceptions, req.body);
    return run(async (tx) => copyCategoryExceptions(tx, organizationId, id, input, await userId(tx)));
  }));

  router.post('/leagues/:id/equivalences/reopen', tenantRoute(auth, 'pricing.manage', ({ req, organizationId, run, userId }) => {
    const id = parseUuid(req.params.id, 'id');
    const { seasonId } = parseWith(seasonRef, req.body);
    return run(async (tx) => reopenEquivalences(tx, organizationId, id, seasonId, await userId(tx)));
  }));

  router.patch('/equivalences/:id', tenantRoute(auth, 'pricing.manage', ({ req, organizationId, run, userId }) => {
    const id = parseUuid(req.params.id, 'id');
    const input = parseWith(equivalenceChanges, req.body);
    return run(async (tx) => updateEquivalence(tx, organizationId, id, input, await userId(tx)));
  }));

  router.delete('/equivalences/:id', tenantRoute(auth, 'pricing.manage', ({ req, organizationId, run, userId }) => {
    const id = parseUuid(req.params.id, 'id');
    return run(async (tx) => removeEquivalence(tx, organizationId, id, await userId(tx)));
  }));

  // Inscripciones.
  router.get('/people/:id/enrollments', tenantRoute(auth, 'members.view', ({ req, organizationId, run }) => {
    const id = parseUuid(req.params.id, 'id');
    const { seasonId } = parseWith(z.object({ seasonId: uuid.optional() }), req.query);
    return run((tx) => listPersonEnrollments(tx, organizationId, id, seasonId));
  }));

  router.post('/people/:id/enrollments', tenantRoute(auth, 'members.edit', ({ req, organizationId, run, userId }) => {
    const id = parseUuid(req.params.id, 'id');
    const input = parseWith(enrollment, req.body);
    return run(async (tx) => serializeEnrollment(await enroll(tx, organizationId, id, input, await userId(tx))));
  }, { status: 201 }));

  router.post('/enrollments/:id/end', tenantRoute(auth, 'members.edit', ({ req, organizationId, run, userId }) => {
    const id = parseUuid(req.params.id, 'id');
    const { endedOn } = parseWith(end, req.body);
    return run(async (tx) => serializeEnrollment(await endEnrollment(tx, organizationId, id, endedOn ?? null, await userId(tx))));
  }));

  router.patch('/enrollments/:id/position', tenantRoute(auth, 'members.edit', ({ req, organizationId, run, userId }) => {
    const id = parseUuid(req.params.id, 'id');
    const input = parseWith(position, req.body);
    return run(async (tx) => serializeEnrollment(await updateEnrollmentPosition(tx, organizationId, id, input.position ?? null, await userId(tx))));
  }));

  router.put('/enrollments/:id/category-exception', tenantRoute(auth, 'members.edit', ({ req, organizationId, run, userId }) => {
    const id = parseUuid(req.params.id, 'id');
    const input = parseWith(exception, req.body);
    return run(async (tx) => serializeEnrollment(await setCategoryException(tx, organizationId, id, input, await userId(tx))));
  }));

  router.delete('/enrollments/:id/category-exception', tenantRoute(auth, 'members.edit', ({ req, organizationId, run, userId }) => {
    const id = parseUuid(req.params.id, 'id');
    return run(async (tx) => serializeEnrollment(await clearCategoryException(tx, organizationId, id, await userId(tx))));
  }));

  return router;
}
