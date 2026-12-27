import { Prisma } from '@prisma/client';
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
 * Copiar AGREGA una excepción para la temporada nueva (`enrollment_season_exceptions`), con la categoría del mismo
 * nombre: la de la temporada anterior no se toca. No cambia ningún cargo (el precio no depende de la categoría
 * deportiva) y queda auditada.
 */

const LIST_LIMIT = 200;

/**
 * La excepción más reciente de otra temporada de la inscripción `e`, si todavía no tiene una para `seasonId`:
 * la que habría que copiar. Sale del puntero de la inscripción o de las excepciones por temporada.
 */
const pendingException = (seasonId: string) => Prisma.sql`
  SELECT c.equivalence_id, c.reason
  FROM (SELECT e.exception_equivalence_id AS equivalence_id, e.exception_reason AS reason
        WHERE e.exception_equivalence_id IS NOT NULL
        UNION ALL
        SELECT se.equivalence_id, se.reason FROM enrollment_season_exceptions se
        WHERE se.organization_id = e.organization_id AND se.enrollment_id = e.id AND se.revoked_at IS NULL) c
  JOIN category_equivalences cx ON cx.organization_id = e.organization_id AND cx.id = c.equivalence_id
  JOIN seasons cs ON cs.organization_id = cx.organization_id AND cs.id = cx.season_id
  WHERE NOT EXISTS (
          SELECT 1 FROM enrollment_season_exceptions t WHERE t.organization_id = e.organization_id
            AND t.enrollment_id = e.id AND t.season_id = ${seasonId}::uuid AND t.revoked_at IS NULL)
    AND NOT EXISTS (
          SELECT 1 FROM category_equivalences p WHERE p.organization_id = e.organization_id
            AND p.id = e.exception_equivalence_id AND p.season_id = ${seasonId}::uuid)
  ORDER BY cs.year DESC, cs.starts_on DESC
  LIMIT 1`;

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
                 OR x.id IN (SELECT se.equivalence_id FROM enrollment_season_exceptions se
                             WHERE se.organization_id = e.organization_id AND se.enrollment_id = e.id AND se.revoked_at IS NULL)
                 OR EXTRACT(YEAR FROM p.birth_date)::int BETWEEN x.birth_year_from AND x.birth_year_to))
      ORDER BY p.last_name, p.first_name, e.id LIMIT ${LIST_LIMIT}`,
    tx.$queryRaw<{
      enrollment_id: string; person_id: string; first_name: string; last_name: string; discipline_name: string;
      category_name: string; reason: string; from_season_id: string; from_year: number; copyable: boolean; total: number;
    }[]>`
      SELECT e.id AS enrollment_id, e.person_id, p.first_name, p.last_name, d.name AS discipline_name, x.name AS category_name,
             src.reason, x.season_id AS from_season_id, s.year AS from_year,
             EXISTS (SELECT 1 FROM category_equivalences y
                     WHERE y.organization_id = e.organization_id AND y.league_id = e.league_id AND y.season_id = ${seasonId}::uuid
                       AND y.status = 'CONFIRMED' AND lower(y.name) = lower(x.name)) AS copyable,
             (count(*) OVER ())::int AS total
      FROM enrollments e
      JOIN LATERAL (${pendingException(seasonId)}) src ON true
      JOIN category_equivalences x ON x.organization_id = e.organization_id AND x.id = src.equivalence_id
      JOIN seasons s ON s.organization_id = x.organization_id AND s.id = x.season_id
      JOIN people p ON p.organization_id = e.organization_id AND p.id = e.person_id
      JOIN disciplines d ON d.organization_id = e.organization_id AND d.id = e.discipline_id
      WHERE e.organization_id = ${organizationId}::uuid AND e.league_id = ${leagueId}::uuid AND e.ended_on IS NULL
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
  if (input.enrollmentIds) {
    const found = await tx.enrollment.count({
      where: {
        organizationId, leagueId, endedOn: null, id: { in: input.enrollmentIds },
        OR: [{ exceptionEquivalenceId: { not: null } }, { seasonExceptions: { some: { revokedAt: null } } }],
      },
    });
    if (found !== new Set(input.enrollmentIds).size) {
      throw badRequest('Alguna inscripción no existe, está dada de baja o no tiene excepción manual en esa liga');
    }
  }
  const only = input.enrollmentIds ? Prisma.sql`AND e.id = ANY(${input.enrollmentIds}::uuid[])` : Prisma.empty;
  const pending = await tx.$queryRaw<{ enrollment_id: string; category_name: string; reason: string }[]>`
    SELECT e.id AS enrollment_id, x.name AS category_name, src.reason
    FROM enrollments e
    JOIN LATERAL (${pendingException(input.toSeasonId)}) src ON true
    JOIN category_equivalences x ON x.organization_id = e.organization_id AND x.id = src.equivalence_id
    WHERE e.organization_id = ${organizationId}::uuid AND e.league_id = ${leagueId}::uuid AND e.ended_on IS NULL ${only}
    ORDER BY e.id`;
  const copied: string[] = [];
  const skipped: { enrollmentId: string; categoryName: string; reason: string }[] = [];
  for (const p of pending) {
    const match = byName.get(p.category_name.toLowerCase());
    if (!match) {
      skipped.push({ enrollmentId: p.enrollment_id, categoryName: p.category_name, reason: `La tabla de la temporada nueva no tiene la categoría "${p.category_name}"` });
      continue;
    }
    const created = await tx.enrollmentSeasonException.create({
      data: {
        organizationId, enrollmentId: p.enrollment_id, seasonId: input.toSeasonId, equivalenceId: match.id,
        reason: p.reason, createdByUserId: userId,
      },
    });
    await audit(tx, organizationId, {
      userId, entity: 'enrollment', entityId: p.enrollment_id, action: 'copy-category-exception', after: created,
    });
    copied.push(p.enrollment_id);
  }
  return { copiedCount: copied.length, copied, skipped };
}
