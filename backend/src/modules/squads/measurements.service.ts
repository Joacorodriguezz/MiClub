import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { badRequest, notFound } from '../../shared/errors/http-error';
import { formatDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { audit } from '../audit/audit.service';
import { currentSeason } from '../sports/sports.service';
import { covers, listPlayers, playing, type SquadRef, type SquadScope } from './squads.service';

/**
 * Estatura y peso. Son datos del cuerpo, muchas veces de menores: permiso propio, solo de los planteles a cargo, y en la
 * auditoría queda quién cargó y a quién, nunca los valores (la actividad la ve gente sin este permiso).
 */

export interface NewMeasurement { personId: string; heightMm: number | null; weightG: number | null }

/** Última estatura y último peso de cada jugador del plantel. Pueden ser de días distintos. */
export async function latestMeasurements(tx: TenantTransaction, organizationId: string, scope: SquadScope, squad: SquadRef) {
  const players = await listPlayers(tx, organizationId, scope, squad);
  const rows = await tx.bodyMeasurement.findMany({
    where: { organizationId, voidedAt: null, personId: { in: players.map((p) => p.id) } }, orderBy: [{ measuredOn: 'desc' }, { createdAt: 'desc' }],
  });
  return players.map(({ id, firstName, lastName }) => {
    const own = rows.filter((r) => r.personId === id);
    return {
      id, firstName, lastName, measuredOn: own[0] ? formatDateOnly(own[0].measuredOn) : null,
      heightMm: own.find((r) => r.heightMm !== null)?.heightMm ?? null, weightG: own.find((r) => r.weightG !== null)?.weightG ?? null,
    };
  });
}

/** Carga de un plantel entero, o de una sola persona. Entra todo o no entra nada. */
export async function recordMeasurements(
  tx: TenantTransaction, organizationId: string, scope: SquadScope, squad: SquadRef, measuredOn: Date, rows: readonly NewMeasurement[], userId: string,
) {
  const date = formatDateOnly(measuredOn);
  if (date > todayInArgentina()) throw badRequest('La fecha de la medición no puede ser futura');
  if (date < '2000-01-01') throw badRequest('Revisá el año de la medición');
  const allowed = new Set((await listPlayers(tx, organizationId, scope, squad)).map((p) => p.id));
  if (rows.some((r) => !allowed.has(r.personId))) throw badRequest('Hay un jugador que no es de este plantel');
  if (new Set(rows.map((r) => r.personId)).size !== rows.length) throw badRequest('Hay un jugador repetido');
  await tx.bodyMeasurement.createMany({ data: rows.map((r) => ({ ...r, organizationId, measuredOn, createdByUserId: userId })) });
  for (const r of rows) await audit(tx, organizationId, { userId, entity: 'body_measurement', entityId: r.personId, action: 'create', after: { measuredOn: date } });
  return { saved: rows.length };
}

/** ¿Está hoy en algún plantel a cargo de quien llama? */
async function requirePlayer(tx: TenantTransaction, organizationId: string, scope: SquadScope, personId: string, missing = 'Jugador inexistente') {
  const person = await tx.person.findFirst({ where: { organizationId, id: personId }, select: { firstName: true, lastName: true } });
  if (person && scope === 'all') return person;
  const today = todayInArgentina();
  const seasonId = (await currentSeason(tx, organizationId, today))?.id ?? null;
  const squads = await tx.$queryRaw<SquadRef[]>`
    SELECT pl.league_id AS "leagueId", pl.category FROM (${playing(organizationId, seasonId, today)}) pl WHERE pl.person_id = ${personId}::uuid`;
  if (!person || !squads.some((s) => covers(scope, s))) throw notFound(missing);
  return person;
}

export async function playerMeasurements(tx: TenantTransaction, organizationId: string, scope: SquadScope, personId: string) {
  const person = await requirePlayer(tx, organizationId, scope, personId);
  const rows = await tx.bodyMeasurement.findMany({ where: { organizationId, personId, voidedAt: null }, orderBy: [{ measuredOn: 'desc' }, { createdAt: 'desc' }] });
  const users = await tx.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.createdByUserId))] } }, select: { id: true, email: true } });
  const by = new Map(users.map((u) => [u.id, u.email]));
  return {
    ...person,
    measurements: rows.map((r) => ({ id: r.id, measuredOn: formatDateOnly(r.measuredOn), heightMm: r.heightMm, weightG: r.weightG, takenBy: by.get(r.createdByUserId) ?? null })),
  };
}

export async function voidMeasurement(tx: TenantTransaction, organizationId: string, scope: SquadScope, id: string, userId: string) {
  const row = await tx.bodyMeasurement.findFirst({ where: { organizationId, id, voidedAt: null } });
  if (!row) throw notFound('Medición inexistente');
  await requirePlayer(tx, organizationId, scope, row.personId, 'Medición inexistente');
  await tx.bodyMeasurement.updateMany({ where: { organizationId, id, voidedAt: null }, data: { voidedAt: new Date(), voidedByUserId: userId } });
  await audit(tx, organizationId, { userId, entity: 'body_measurement', entityId: row.personId, action: 'void', before: { measuredOn: formatDateOnly(row.measuredOn) } });
}
