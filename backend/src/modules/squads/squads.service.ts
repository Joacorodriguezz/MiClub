import { Prisma } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { badRequest, HttpError, notFound } from '../../shared/errors/http-error';
import { formatDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { derivedCategory } from '../finance/debtors.service';
import { currentSeason } from '../sports/sports.service';

/**
 * Planteles: lo que ve un director técnico. Un plantel es una categoría deportiva de una liga, y la categoría se deriva
 * (doc 02), así que acá se guarda el nombre y no la lista de jugadores. Nada de este módulo lee deudas ni pagos.
 */

/** `category` null: toda la liga. */
export interface SquadRef { leagueId: string; category: string | null }

export interface Squad extends SquadRef {
  leagueName: string;
  disciplineId: string;
  disciplineName: string;
  players: number;
}

/** Los planteles que puede ver quien llama. `all`: el dueño. */
export type SquadScope = 'all' | readonly SquadRef[];

export const same = (a: string | null, b: string | null) => (a ?? '').toLowerCase() === (b ?? '').toLowerCase();

export const covers = (scope: SquadScope, squad: SquadRef): boolean =>
  scope === 'all' || scope.some((s) => s.leagueId === squad.leagueId && (s.category === null || (squad.category !== null && same(s.category, squad.category))));

/** Se lee en cada pedido: sacarle un plantel a alguien rige al instante. */
export async function squadScope(
  tx: TenantTransaction, organizationId: string, caller: { role: 'OWNER' | 'ADMIN'; userId: string },
): Promise<SquadScope> {
  if (caller.role === 'OWNER') return 'all';
  return tx.squadAssignment.findMany({
    where: { organizationId, revokedAt: null, membership: { userId: caller.userId, deletedAt: null } },
    select: { leagueId: true, category: true },
  });
}

/** Inscripciones vigentes con la categoría de la temporada. */
export const playing = (organizationId: string, seasonId: string | null, today: string) => Prisma.sql`
  SELECT e.id, e.person_id, e.league_id, e.position, ${derivedCategory(seasonId)} AS category
  FROM enrollments e
  JOIN people p ON p.organization_id = e.organization_id AND p.id = e.person_id AND p.status <> 'INACTIVE'
  WHERE e.organization_id = ${organizationId}::uuid
    AND e.started_on <= ${today}::date AND (e.ended_on IS NULL OR e.ended_on >= ${today}::date)`;

/** Las categorías confirmadas de la temporada, y quienes quedaron sin ninguna si los hay. */
export async function listSquads(
  tx: TenantTransaction, organizationId: string, scope: SquadScope, today: string = todayInArgentina(),
): Promise<Squad[]> {
  const seasonId = (await currentSeason(tx, organizationId, today))?.id ?? null;
  const squads = await tx.$queryRaw<Squad[]>`
    WITH playing AS MATERIALIZED (${playing(organizationId, seasonId, today)}),
    squads AS (
      SELECT x.league_id, x.name AS category, MIN(x.birth_year_from) AS year FROM category_equivalences x
      WHERE x.organization_id = ${organizationId}::uuid AND x.season_id = ${seasonId}::uuid AND x.status = 'CONFIRMED'
      GROUP BY 1, 2
      UNION ALL
      SELECT DISTINCT league_id, NULL::text, NULL::int FROM playing WHERE category IS NULL)
    SELECT d.id AS "disciplineId", d.name AS "disciplineName", l.id AS "leagueId", l.name AS "leagueName", s.category,
           (SELECT count(DISTINCT pl.person_id) FROM playing pl
             WHERE pl.league_id = s.league_id AND pl.category IS NOT DISTINCT FROM s.category)::int AS players
    FROM squads s
    JOIN leagues l ON l.organization_id = ${organizationId}::uuid AND l.id = s.league_id AND l.deleted_at IS NULL
    JOIN disciplines d ON d.organization_id = l.organization_id AND d.id = l.discipline_id AND d.deleted_at IS NULL
    ORDER BY d.name, l.name, s.year DESC NULLS LAST, s.category`;
  return squads.filter((s) => covers(scope, s));
}

export interface Player {
  id: string;
  firstName: string;
  lastName: string;
  birthDate: string | null;
  position: string | null;
  emergencyName: string | null;
  emergencyRelation: string | null;
  emergencyPhone: string | null;
}

/**
 * Los jugadores de un plantel. Solo lo que hace falta en la cancha: sin DNI, sin datos de la cuenta y sin el estado de
 * la persona en el club, que puede delatar una deuda.
 */
export async function listPlayers(
  tx: TenantTransaction, organizationId: string, scope: SquadScope, squad: SquadRef, today: string = todayInArgentina(),
): Promise<Player[]> {
  // Mismo mensaje si no existe o si es de otro DT.
  if (!covers(scope, squad)) throw notFound('Plantel inexistente');
  const seasonId = (await currentSeason(tx, organizationId, today))?.id ?? null;
  const rows = await tx.$queryRaw<(Omit<Player, 'birthDate'> & { birthDate: Date | null })[]>`
    WITH playing AS MATERIALIZED (${playing(organizationId, seasonId, today)})
    SELECT DISTINCT ON (p.last_name, p.first_name, p.id) p.id, p.first_name AS "firstName", p.last_name AS "lastName", p.birth_date AS "birthDate", pl.position,
           p.emergency_name AS "emergencyName", p.emergency_relation AS "emergencyRelation", p.emergency_phone AS "emergencyPhone"
    FROM playing pl
    JOIN people p ON p.organization_id = ${organizationId}::uuid AND p.id = pl.person_id
    WHERE pl.league_id = ${squad.leagueId}::uuid AND lower(pl.category) IS NOT DISTINCT FROM lower(${squad.category}::text)
    ORDER BY p.last_name, p.first_name, p.id`;
  return rows.map((r) => ({ ...r, birthDate: r.birthDate && formatDateOnly(r.birthDate) }));
}

export async function memberSquads(tx: TenantTransaction, organizationId: string, membershipId: string): Promise<SquadRef[]> {
  const member = await tx.organizationMembership.findFirst({ where: { id: membershipId, organizationId, deletedAt: null }, select: { id: true } });
  if (!member) throw notFound('Miembro inexistente');
  return tx.squadAssignment.findMany({
    where: { organizationId, membershipId, revokedAt: null }, select: { leagueId: true, category: true }, orderBy: [{ leagueId: 'asc' }, { category: 'asc' }],
  });
}

/** Solo el dueño, y lo comprueba también la base (`app_set_squad_assignments`). */
export async function setMemberSquads(
  tx: TenantTransaction, organizationId: string, actorAuthUserId: string, membershipId: string, squads: readonly SquadRef[],
): Promise<void> {
  const [row] = await tx.$queryRaw<{ result: string }[]>`
    SELECT app_set_squad_assignments(${actorAuthUserId}::uuid, ${organizationId}::uuid, ${membershipId}::uuid, ${JSON.stringify(squads)}::jsonb) AS result`;
  switch (row?.result) {
    case 'ok': return;
    case 'not_found': throw notFound('Miembro inexistente');
    case 'target_is_owner': throw new HttpError(403, 'El dueño del club ve todos los planteles');
    case 'invalid_squad': throw badRequest('Esa liga no existe o está dada de baja');
    default: throw new HttpError(403, 'Solo el dueño del club puede hacer esto');
  }
}
