import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { badRequest, conflict, notFound } from '../../shared/errors/http-error';
import { formatDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { audit } from '../audit/audit.service';
import { currentSeason } from '../sports/sports.service';
import { covers, listPlayers, playing, type SquadRef, type SquadScope } from './squads.service';

/**
 * Estatura y peso. Son datos del cuerpo, muchas veces de menores: permiso propio, solo de los planteles a cargo, y en la
 * auditoría queda quién cargó y a quién, nunca los valores (la actividad la ve gente sin este permiso).
 */

export interface NewMeasurement { personId: string; heightMm: number | null; weightG: number | null }

/** Última estatura y último peso de cada jugador del plantel, cada uno con su fecha: pueden ser de días distintos. */
export async function latestMeasurements(tx: TenantTransaction, organizationId: string, scope: SquadScope, squad: SquadRef) {
  const players = await listPlayers(tx, organizationId, scope, squad);
  const rows = await tx.bodyMeasurement.findMany({
    where: { organizationId, voidedAt: null, personId: { in: players.map((p) => p.id) } }, orderBy: [{ measuredOn: 'desc' }, { createdAt: 'desc' }],
  });
  return players.map(({ id, firstName, lastName }) => {
    const own = rows.filter((r) => r.personId === id);
    const height = own.find((r) => r.heightMm !== null);
    const weight = own.find((r) => r.weightG !== null);
    return {
      id, firstName, lastName,
      heightMm: height?.heightMm ?? null, heightOn: height ? formatDateOnly(height.measuredOn) : null,
      weightG: weight?.weightG ?? null, weightOn: weight ? formatDateOnly(weight.measuredOn) : null,
    };
  });
}

/** La fecha de una medición, ya revisada. */
export function measurementDate(measuredOn: Date): string {
  const date = formatDateOnly(measuredOn);
  if (date > todayInArgentina()) throw badRequest('La fecha de la medición no puede ser futura');
  if (date < '2000-01-01') throw badRequest('Revisá el año de la medición');
  return date;
}

/** Carga de un plantel entero, o de una sola persona. Entra todo o no entra nada. Con `requestId`, reenviarla no la duplica. */
export async function recordMeasurements(
  tx: TenantTransaction, organizationId: string, scope: SquadScope, squad: SquadRef, measuredOn: Date, rows: readonly NewMeasurement[], userId: string, requestId: string | null,
) {
  const date = measurementDate(measuredOn);
  const allowed = new Set((await listPlayers(tx, organizationId, scope, squad)).map((p) => p.id));
  if (rows.some((r) => !allowed.has(r.personId))) throw badRequest('Hay un jugador que no es de este plantel');
  if (new Set(rows.map((r) => r.personId)).size !== rows.length) throw badRequest('Hay un jugador repetido');
  const { count } = await tx.bodyMeasurement.createMany({
    data: rows.map((r) => ({ ...r, organizationId, measuredOn, createdByUserId: userId, requestId })), skipDuplicates: true,
  });
  if (requestId) {
    const kept = await tx.bodyMeasurement.findMany({ where: { organizationId, requestId, voidedAt: null } });
    const identical = kept.length === rows.length && rows.every((r) => kept.some((k) => k.personId === r.personId
      && k.heightMm === r.heightMm && k.weightG === r.weightG && formatDateOnly(k.measuredOn) === date && k.createdByUserId === userId));
    // Entró todo o ya estaba todo. Una mezcla es otra carga con la misma clave: no se guarda nada.
    if (!identical || (count !== 0 && count !== rows.length)) throw conflict('Estas mediciones ya se habían guardado con otros datos. Actualizá la pantalla y revisalas');
    if (count === 0) return { saved: rows.length };
  }
  for (const r of rows) await audit(tx, organizationId, { userId, entity: 'body_measurement', entityId: r.personId, action: 'create', after: { measuredOn: date } });
  return { saved: rows.length };
}

/** ¿Está hoy en algún plantel a cargo de quien llama? */
export async function requirePlayer(tx: TenantTransaction, organizationId: string, scope: SquadScope, personId: string, missing = 'Jugador inexistente') {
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
  const { count } = await tx.bodyMeasurement.updateMany({ where: { organizationId, id, voidedAt: null }, data: { voidedAt: new Date(), voidedByUserId: userId } });
  if (count === 0) throw notFound('Medición inexistente');
  await audit(tx, organizationId, { userId, entity: 'body_measurement', entityId: row.personId, action: 'void', before: { measuredOn: formatDateOnly(row.measuredOn) } });
}
