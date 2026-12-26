import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { badRequest, conflict } from '../../shared/errors/http-error';
import { audit } from '../audit/audit.service';
import { requireLeague, requireSeason } from './sports.service';

/**
 * Cambio de temporada: qué queda mal al confirmar la tabla de equivalencias de una liga, y cómo copiar las
 * excepciones manuales. La categoría NO se guarda (se deriva de la fecha de nacimiento y la tabla de la
 * temporada), pero la excepción manual de una inscripción apunta a una fila de UNA temporada: al confirmar la
 * siguiente, esa excepción deja de regir sin que nadie lo note. Acá se avisa y se puede copiar.
 *
 * Una excepción copiada se RE-APUNTA a la fila del mismo nombre de la temporada nueva (una inscripción tiene una
 * sola excepción): la categoría de esa inscripción en la temporada anterior pasa a verse derivada. No cambia
 * ningún cargo (el precio no depende de la categoría deportiva) y queda auditada con el antes y el después.
 */

const LIST_LIMIT = 200;

export interface SeasonChangeWarnings {
  /** Inscripciones vigentes de la liga que en esta temporada no caen en ninguna categoría. */
  withoutCategory: { total: number; items: { enrollmentId: string; personId: string; name: string; birthYear: number | null; disciplineName: string }[] };
  /** Inscripciones vigentes con excepción manual de OTRA temporada: no rigen en esta. */
  manualExceptions: {
    total: number;
    items: {
      enrollmentId: string; personId: string; name: string; disciplineName: string; categoryName: string; reason: string;
      fromSeasonId: string; fromSeasonYear: number;
      /** Hay una categoría con el mismo nombre en la tabla de esta temporada: se puede copiar. */
      copyable: boolean;
    }[];
  };
}

export async function seasonChangeWarnings(
  tx: TenantTransaction, organizationId: string, leagueId: string, seasonId: string,
): Promise<SeasonChangeWarnings> {
  const [without, exceptions] = await Promise.all([
    tx.$queryRaw<{ enrollment_id: string; person_id: string; first_name: string; last_name: string; birth_year: number | null; discipline_name: string; total: number }[]>`
      SELECT e.id AS enrollment_id, e.person_id, p.first_name, p.last_name, EXTRACT(YEAR FROM p.birth_date)::int AS birth_year,
             d.name AS discipline_name, (count(*) OVER ())::int AS total
      FROM enrollments e
      JOIN people p ON p.organization_id = e.organization_id AND p.id = e.person_id
      JOIN disciplines d ON d.organization_id = e.organization_id AND d.id = e.discipline_id
      WHERE e.organization_id = ${organizationId}::uuid AND e.league_id = ${leagueId}::uuid AND e.ended_on IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM category_equivalences x
          WHERE x.organization_id = e.organization_id AND x.league_id = e.league_id AND x.season_id = ${seasonId}::uuid
            AND x.status = 'CONFIRMED'
            AND (x.id = e.exception_equivalence_id
                 OR EXTRACT(YEAR FROM p.birth_date)::int BETWEEN x.birth_year_from AND x.birth_year_to))
      ORDER BY p.last_name, p.first_name, e.id LIMIT ${LIST_LIMIT}`,
    tx.$queryRaw<{
      enrollment_id: string; person_id: string; first_name: string; last_name: string; discipline_name: string;
      category_name: string; reason: string; from_season_id: string; from_year: number; copyable: boolean; total: number;
    }[]>`
      SELECT e.id AS enrollment_id, e.person_id, p.first_name, p.last_name, d.name AS discipline_name, x.name AS category_name,
             e.exception_reason AS reason, x.season_id AS from_season_id, s.year AS from_year,
             EXISTS (SELECT 1 FROM category_equivalences y
                     WHERE y.organization_id = e.organization_id AND y.league_id = e.league_id AND y.season_id = ${seasonId}::uuid
                       AND y.status = 'CONFIRMED' AND lower(y.name) = lower(x.name)) AS copyable,
             (count(*) OVER ())::int AS total
      FROM enrollments e
      JOIN category_equivalences x ON x.organization_id = e.organization_id AND x.id = e.exception_equivalence_id
      JOIN seasons s ON s.organization_id = x.organization_id AND s.id = x.season_id
      JOIN people p ON p.organization_id = e.organization_id AND p.id = e.person_id
      JOIN disciplines d ON d.organization_id = e.organization_id AND d.id = e.discipline_id
      WHERE e.organization_id = ${organizationId}::uuid AND e.league_id = ${leagueId}::uuid AND e.ended_on IS NULL
        AND x.season_id <> ${seasonId}::uuid
      ORDER BY p.last_name, p.first_name, e.id LIMIT ${LIST_LIMIT}`,
  ]);
  return {
    withoutCategory: {
      total: without[0]?.total ?? 0,
      items: without.map((r) => ({
        enrollmentId: r.enrollment_id, personId: r.person_id, name: `${r.last_name}, ${r.first_name}`,
        birthYear: r.birth_year, disciplineName: r.discipline_name,
      })),
    },
    manualExceptions: {
      total: exceptions[0]?.total ?? 0,
      items: exceptions.map((r) => ({
        enrollmentId: r.enrollment_id, personId: r.person_id, name: `${r.last_name}, ${r.first_name}`,
        disciplineName: r.discipline_name, categoryName: r.category_name, reason: r.reason,
        fromSeasonId: r.from_season_id, fromSeasonYear: r.from_year, copyable: r.copyable,
      })),
    },
  };
}

/**
 * Copia a la temporada `toSeasonId` las excepciones manuales de otras temporadas de las inscripciones vigentes de la
 * liga (o solo las de `enrollmentIds`). Cada una pasa a la categoría del mismo nombre de la tabla nueva, que tiene
 * que estar confirmada. Las que no tienen esa categoría se informan y no se tocan.
 */
export async function copyCategoryExceptions(
  tx: TenantTransaction,
  organizationId: string,
  leagueId: string,
  input: { toSeasonId: string; enrollmentIds?: string[] },
  userId: string,
) {
  await requireLeague(tx, organizationId, leagueId);
  await requireSeason(tx, organizationId, input.toSeasonId);
  const target = await tx.categoryEquivalence.findMany({ where: { organizationId, leagueId, seasonId: input.toSeasonId } });
  if (target.length === 0 || target.some((r) => r.status !== 'CONFIRMED')) {
    throw conflict('La tabla de la temporada de destino tiene que estar confirmada');
  }
  const byName = new Map(target.map((r) => [r.name.toLowerCase(), r]));
  const enrollments = await tx.enrollment.findMany({
    where: {
      organizationId, leagueId, endedOn: null, exceptionEquivalenceId: { not: null },
      ...(input.enrollmentIds ? { id: { in: input.enrollmentIds } } : {}),
    },
    include: { exception: true },
    orderBy: { id: 'asc' },
  });
  if (input.enrollmentIds && enrollments.length !== new Set(input.enrollmentIds).size) {
    throw badRequest('Alguna inscripción no existe, está dada de baja o no tiene excepción manual en esa liga');
  }
  const copied: string[] = [];
  const skipped: { enrollmentId: string; categoryName: string; reason: string }[] = [];
  for (const e of enrollments) {
    const from = e.exception!;
    if (from.seasonId === input.toSeasonId) continue;
    const match = byName.get(from.name.toLowerCase());
    if (!match) {
      skipped.push({ enrollmentId: e.id, categoryName: from.name, reason: `La tabla de la temporada nueva no tiene la categoría "${from.name}"` });
      continue;
    }
    const after = await tx.enrollment.update({
      where: { organizationId_id: { organizationId, id: e.id } },
      data: { exceptionEquivalenceId: match.id },
    });
    await audit(tx, organizationId, {
      userId, entity: 'enrollment', entityId: e.id, action: 'copy-category-exception',
      before: { exceptionEquivalenceId: e.exceptionEquivalenceId, exceptionReason: e.exceptionReason },
      after: { exceptionEquivalenceId: after.exceptionEquivalenceId, exceptionReason: after.exceptionReason, toSeasonId: input.toSeasonId },
    });
    copied.push(e.id);
  }
  return { copiedCount: copied.length, copied, skipped };
}
