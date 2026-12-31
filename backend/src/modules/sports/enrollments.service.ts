import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { badRequest, conflict, isUniqueViolation, notFound } from '../../shared/errors/http-error';
import { formatDateOnly, parseDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { audit } from '../audit/audit.service';
import { birthYearOf, deriveCategory } from './categories';
import { currentSeason, requireDiscipline, requireLeague, requireSeason } from './sports.service';

/**
 * Inscripciones: vínculo socio ↔ disciplina y liga, con alta, baja y excepción manual de
 * categoría. La categoría deportiva NO es un campo: se deriva (ver `categories.ts`).
 */

async function requireEnrollment(tx: TenantTransaction, organizationId: string, id: string) {
  const enrollment = await tx.enrollment.findFirst({ where: { organizationId, id } });
  if (!enrollment) throw notFound('Inscripción inexistente');
  return enrollment;
}

/** Alta en una disciplina y liga. La fecha de nacimiento es obligatoria: de ella sale la categoría. */
export async function enroll(
  tx: TenantTransaction,
  organizationId: string,
  personId: string,
  input: { disciplineId: string; leagueId: string; startedOn?: Date | null; position?: string | null },
  userId: string,
) {
  const person = await tx.person.findFirst({ where: { organizationId, id: personId } });
  if (!person) throw notFound('Socio inexistente');
  if (person.status !== 'ACTIVE') throw conflict('Solo se inscribe a socios activos');
  if (!person.birthDate) {
    throw badRequest('El socio necesita fecha de nacimiento para inscribirse en una disciplina: cargala primero');
  }
  await requireDiscipline(tx, organizationId, input.disciplineId);
  const league = await requireLeague(tx, organizationId, input.leagueId);
  if (league.disciplineId !== input.disciplineId) throw badRequest('La liga no es de esa disciplina');
  try {
    const enrollment = await tx.enrollment.create({
      data: {
        organizationId, personId, disciplineId: input.disciplineId, leagueId: input.leagueId,
        startedOn: input.startedOn ?? parseDateOnly(todayInArgentina(), 'startedOn'), createdByUserId: userId,
        position: input.position?.trim() || null,
      },
    });
    await audit(tx, organizationId, { userId, entity: 'enrollment', entityId: enrollment.id, action: 'create', after: enrollment });
    return enrollment;
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('El socio ya está inscripto en esa disciplina');
    throw err;
  }
}

/** Corrige el puesto sin cerrar la inscripción. */
export async function updateEnrollmentPosition(tx: TenantTransaction, organizationId: string, id: string, position: string | null, userId: string) {
  const before = await requireEnrollment(tx, organizationId, id);
  const after = await tx.enrollment.update({ where: { organizationId_id: { organizationId, id } }, data: { position: position?.trim() || null } });
  await audit(tx, organizationId, { userId, entity: 'enrollment', entityId: id, action: 'update-position', before, after });
  return after;
}

/**
 * Baja de UNA disciplina: cierra esa inscripción con `endedOn` (por defecto, hoy). Las demás
 * siguen cobrándose y la deuda anterior queda: la baja corta cargos futuros, no perdona.
 */
export async function endEnrollment(
  tx: TenantTransaction, organizationId: string, id: string, endedOn: Date | null, userId: string,
) {
  const before = await requireEnrollment(tx, organizationId, id);
  if (before.endedOn) throw conflict('La inscripción ya está dada de baja');
  const date = endedOn ?? parseDateOnly(todayInArgentina(), 'endedOn');
  if (date < before.startedOn) throw badRequest('La baja no puede ser anterior al alta');
  const after = await tx.enrollment.update({
    where: { organizationId_id: { organizationId, id } },
    data: { endedOn: date, endedByUserId: userId },
  });
  await audit(tx, organizationId, { userId, entity: 'enrollment', entityId: id, action: 'end', before, after });
  return after;
}

/** Excepción manual: el socio juega en otra categoría de la liga (por ejemplo, una mayor). Exige motivo. */
export async function setCategoryException(
  tx: TenantTransaction,
  organizationId: string,
  id: string,
  input: { equivalenceId: string; reason: string },
  userId: string,
) {
  const before = await requireEnrollment(tx, organizationId, id);
  if (before.endedOn) throw conflict('La inscripción está dada de baja');
  const equivalence = await tx.categoryEquivalence.findFirst({
    where: { organizationId, id: input.equivalenceId, leagueId: before.leagueId },
  });
  if (!equivalence) throw badRequest('La categoría no existe en la liga de la inscripción');
  if (equivalence.status !== 'CONFIRMED') throw conflict('Solo se puede elegir una categoría de una tabla confirmada');
  // La excepción anterior de OTRA temporada no se pierde al apuntar a la nueva; la de esta temporada queda reemplazada.
  await tx.enrollmentSeasonException.updateMany({
    where: { organizationId, enrollmentId: id, seasonId: equivalence.seasonId, revokedAt: null },
    data: { revokedAt: new Date(), revokedByUserId: userId },
  });
  if (before.exceptionEquivalenceId) {
    const previous = await tx.categoryEquivalence.findFirst({ where: { organizationId, id: before.exceptionEquivalenceId } });
    if (previous && previous.seasonId !== equivalence.seasonId) {
      const kept = await tx.enrollmentSeasonException.findFirst({
        where: { organizationId, enrollmentId: id, seasonId: previous.seasonId, revokedAt: null },
      });
      if (!kept) {
        await tx.enrollmentSeasonException.create({
          data: {
            organizationId, enrollmentId: id, seasonId: previous.seasonId, equivalenceId: previous.id,
            reason: before.exceptionReason!, createdByUserId: userId,
          },
        });
      }
    }
  }
  const after = await tx.enrollment.update({
    where: { organizationId_id: { organizationId, id } },
    data: { exceptionEquivalenceId: equivalence.id, exceptionReason: input.reason },
  });
  await audit(tx, organizationId, { userId, entity: 'enrollment', entityId: id, action: 'set-category-exception', before, after });
  return after;
}

/** Quita la excepción de la temporada vigente y de las que vienen; las de temporadas anteriores quedan como historia. */
export async function clearCategoryException(
  tx: TenantTransaction, organizationId: string, id: string, userId: string, today?: string,
) {
  const before = await requireEnrollment(tx, organizationId, id);
  const current = await currentSeason(tx, organizationId, today);
  const stored = await tx.enrollmentSeasonException.findMany({
    where: { organizationId, enrollmentId: id, revokedAt: null },
    select: { id: true, season: { select: { year: true } } },
  });
  const pointed = before.exceptionEquivalenceId
    ? await tx.categoryEquivalence.findFirst({
        where: { organizationId, id: before.exceptionEquivalenceId }, select: { season: { select: { year: true } } },
      })
    : null;
  const from = current?.year ?? 0;
  const revoke = stored.filter((s) => s.season.year >= from).map((s) => s.id);
  const clearPointer = pointed !== null && pointed.season.year >= from;
  if (!clearPointer && revoke.length === 0) return before;
  if (revoke.length > 0) {
    await tx.enrollmentSeasonException.updateMany({
      where: { organizationId, id: { in: revoke } }, data: { revokedAt: new Date(), revokedByUserId: userId },
    });
  }
  const after = clearPointer
    ? await tx.enrollment.update({
        where: { organizationId_id: { organizationId, id } },
        data: { exceptionEquivalenceId: null, exceptionReason: null },
      })
    : before;
  await audit(tx, organizationId, {
    userId, entity: 'enrollment', entityId: id, action: 'clear-category-exception',
    before, after: { ...after, revokedSeasonExceptions: revoke },
  });
  return after;
}

/** Inscripciones de un socio con su categoría deportiva derivada en una temporada (por defecto, la vigente). */
export async function listPersonEnrollments(
  tx: TenantTransaction, organizationId: string, personId: string, seasonId?: string,
) {
  const person = await tx.person.findFirst({ where: { organizationId, id: personId }, select: { birthDate: true } });
  if (!person) throw notFound('Socio inexistente');
  const season = seasonId ? await requireSeason(tx, organizationId, seasonId) : await currentSeason(tx, organizationId);
  const enrollments = await tx.enrollment.findMany({
    where: { organizationId, personId },
    orderBy: [{ endedOn: { sort: 'asc', nulls: 'first' } }, { startedOn: 'desc' }],
    include: { discipline: { select: { name: true } }, league: { select: { name: true } } },
  });
  const tables = season
    ? await tx.categoryEquivalence.findMany({
        where: { organizationId, seasonId: season.id, status: 'CONFIRMED', leagueId: { in: enrollments.map((e) => e.leagueId) } },
      })
    : [];
  const stored = season
    ? await tx.enrollmentSeasonException.findMany({
        where: { organizationId, seasonId: season.id, revokedAt: null, enrollmentId: { in: enrollments.map((e) => e.id) } },
        select: { enrollmentId: true, equivalenceId: true, reason: true },
      })
    : [];
  return {
    seasonId: season?.id ?? null,
    enrollments: enrollments.map((e) => {
      const rows = tables.filter((t) => t.leagueId === e.leagueId);
      const own = stored.find((s) => s.enrollmentId === e.id);
      const pointed = rows.find((r) => r.id === e.exceptionEquivalenceId);
      const exception = pointed ?? rows.find((r) => r.id === own?.equivalenceId) ?? null;
      const category = person.birthDate ? deriveCategory(birthYearOf(formatDateOnly(person.birthDate)), rows, exception) : null;
      return {
        id: e.id,
        disciplineId: e.disciplineId, disciplineName: e.discipline.name,
        leagueId: e.leagueId, leagueName: e.league.name,
        startedOn: formatDateOnly(e.startedOn), endedOn: e.endedOn && formatDateOnly(e.endedOn),
        position: e.position,
        category: category && { name: category.name, isException: category.isException },
        exceptionReason: !pointed && own ? own.reason : e.exceptionReason,
      };
    }),
  };
}
