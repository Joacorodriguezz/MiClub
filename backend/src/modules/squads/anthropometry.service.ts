import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { badRequest, conflict, notFound } from '../../shared/errors/http-error';
import { formatDateOnly } from '../../shared/utils/dates';
import { audit } from '../audit/audit.service';
import { measurementDate, requirePlayer } from './measurements.service';
import type { SquadScope } from './squads.service';

/**
 * Antropometría: la toma el nutricionista. Mismas reglas que la estatura y el peso (permiso propio, solo de los planteles
 * a cargo, valores fuera de la auditoría). La app guarda lo medido: no calcula grasa, índices ni recomendaciones.
 */

/** Cada medida con su mínimo y su máximo, en décimas de milímetro. Frenan un error de tipeo; los repite la base. */
export const SITES = {
  tricepsFold: [10, 1_000],
  subscapularFold: [10, 1_000],
  bicepsFold: [10, 1_000],
  iliacCrestFold: [10, 1_000],
  supraspinaleFold: [10, 1_000],
  abdominalFold: [10, 1_000],
  thighFold: [10, 1_000],
  calfFold: [10, 1_000],
  relaxedArmGirth: [500, 20_000],
  flexedArmGirth: [500, 20_000],
  waistGirth: [500, 20_000],
  hipGirth: [500, 20_000],
  thighGirth: [500, 20_000],
  calfGirth: [500, 20_000],
  humerusBreadth: [200, 2_000],
  wristBreadth: [200, 2_000],
  femurBreadth: [200, 2_000],
  sittingHeight: [3_000, 15_000],
  armSpan: [5_000, 25_000],
} as const satisfies Record<string, readonly [number, number]>;

export type Site = keyof typeof SITES;
export const SITE_KEYS = Object.keys(SITES) as Site[];
export type SiteValues = Record<Site, number | null>;

const valuesOf = (row: SiteValues) => Object.fromEntries(SITE_KEYS.map((k) => [k, row[k]])) as SiteValues;

/** Con `requestId`, reenviar la misma toma devuelve la que ya estaba. */
export async function recordAnthropometry(
  tx: TenantTransaction, organizationId: string, scope: SquadScope, personId: string, measuredOn: Date, values: SiteValues, userId: string, requestId: string,
) {
  const date = measurementDate(measuredOn);
  if (SITE_KEYS.every((k) => values[k] === null)) throw badRequest('Cargá al menos una medida');
  await requirePlayer(tx, organizationId, scope, personId);
  const { count } = await tx.anthropometry.createMany({
    data: [{ ...values, organizationId, personId, measuredOn, createdByUserId: userId, requestId }], skipDuplicates: true,
  });
  const kept = await tx.anthropometry.findFirst({ where: { organizationId, requestId } });
  if (count === 0) {
    const identical = kept !== null && kept.voidedAt === null && kept.personId === personId && kept.createdByUserId === userId
      && formatDateOnly(kept.measuredOn) === date && SITE_KEYS.every((k) => kept[k] === values[k]);
    if (!identical) throw conflict('Esta toma ya se había guardado con otros datos. Actualizá la pantalla y revisala');
    return { id: kept.id };
  }
  await audit(tx, organizationId, { userId, entity: 'anthropometry', entityId: personId, action: 'create', after: { measuredOn: date } });
  return { id: kept!.id };
}

/** Las tomas de un jugador, de la más nueva a la más vieja. */
export async function playerAnthropometry(tx: TenantTransaction, organizationId: string, scope: SquadScope, personId: string) {
  const person = await requirePlayer(tx, organizationId, scope, personId);
  const rows = await tx.anthropometry.findMany({ where: { organizationId, personId, voidedAt: null }, orderBy: [{ measuredOn: 'desc' }, { createdAt: 'desc' }] });
  const users = await tx.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.createdByUserId))] } }, select: { id: true, email: true } });
  const by = new Map(users.map((u) => [u.id, u.email]));
  return {
    ...person,
    sessions: rows.map((r) => ({ id: r.id, measuredOn: formatDateOnly(r.measuredOn), takenBy: by.get(r.createdByUserId) ?? null, values: valuesOf(r) })),
  };
}

export async function voidAnthropometry(tx: TenantTransaction, organizationId: string, scope: SquadScope, id: string, userId: string) {
  const row = await tx.anthropometry.findFirst({ where: { organizationId, id, voidedAt: null } });
  if (!row) throw notFound('Toma inexistente');
  await requirePlayer(tx, organizationId, scope, row.personId, 'Toma inexistente');
  const { count } = await tx.anthropometry.updateMany({ where: { organizationId, id, voidedAt: null }, data: { voidedAt: new Date(), voidedByUserId: userId } });
  if (count === 0) throw notFound('Toma inexistente');
  await audit(tx, organizationId, { userId, entity: 'anthropometry', entityId: row.personId, action: 'void', before: { measuredOn: formatDateOnly(row.measuredOn) } });
}
