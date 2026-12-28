import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { badRequest, conflict, isUniqueViolation, notFound } from '../../shared/errors/http-error';
import { formatDateOnly, parseDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { audit } from '../audit/audit.service';
import { defaultSeasonDates, findOverlap, shiftEquivalences } from './categories';

/**
 * Disciplinas, ligas, temporadas y tablas de equivalencias de categorías (doc 02).
 * Todo cambio de configuración queda auditado y no toca cargos ya emitidos.
 */

// --- Disciplinas y ligas ---------------------------------------------------------------------

export async function requireDiscipline(tx: TenantTransaction, organizationId: string, id: string) {
  const discipline = await tx.discipline.findFirst({ where: { organizationId, id, deletedAt: null } });
  if (!discipline) throw notFound('Disciplina inexistente');
  return discipline;
}

export async function requireLeague(tx: TenantTransaction, organizationId: string, id: string) {
  const league = await tx.league.findFirst({ where: { organizationId, id, deletedAt: null } });
  if (!league) throw notFound('Liga inexistente');
  return league;
}

export async function listDisciplines(tx: TenantTransaction, organizationId: string) {
  const [disciplines, counts] = await Promise.all([
    tx.discipline.findMany({
      where: { organizationId, deletedAt: null },
      orderBy: { name: 'asc' },
      include: { leagues: { where: { deletedAt: null }, orderBy: { name: 'asc' } } },
    }),
    tx.enrollment.groupBy({
      by: ['disciplineId'],
      where: { organizationId, endedOn: null },
      _count: { _all: true },
    }),
  ]);
  const active = new Map(counts.map((c) => [c.disciplineId, c._count._all]));
  return disciplines.map((d) => ({
    id: d.id,
    name: d.name,
    activeEnrollments: active.get(d.id) ?? 0,
    leagues: d.leagues.map((l) => ({ id: l.id, name: l.name })),
  }));
}

export async function createDiscipline(tx: TenantTransaction, organizationId: string, name: string, userId: string) {
  try {
    const discipline = await tx.discipline.create({ data: { organizationId, name } });
    await audit(tx, organizationId, { userId, entity: 'discipline', entityId: discipline.id, action: 'create', after: discipline });
    return discipline;
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('Ya existe una disciplina con ese nombre');
    throw err;
  }
}

/** Renombra o da de baja una disciplina. No se da de baja con inscripciones vigentes. */
export async function updateDiscipline(
  tx: TenantTransaction,
  organizationId: string,
  id: string,
  changes: { name?: string; active?: boolean },
  userId: string,
) {
  const before = await requireDiscipline(tx, organizationId, id);
  if (changes.active === false) {
    const open = await tx.enrollment.count({ where: { organizationId, disciplineId: id, endedOn: null } });
    if (open > 0) throw conflict(`La disciplina tiene ${open} inscripciones vigentes: dalas de baja antes`);
  }
  try {
    const after = await tx.discipline.update({
      where: { organizationId_id: { organizationId, id } },
      data: { ...(changes.name ? { name: changes.name } : {}), ...(changes.active === false ? { deletedAt: new Date() } : {}) },
    });
    await audit(tx, organizationId, {
      userId, entity: 'discipline', entityId: id, action: changes.active === false ? 'deactivate' : 'update', before, after,
    });
    return after;
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('Ya existe una disciplina con ese nombre');
    throw err;
  }
}

export async function createLeague(
  tx: TenantTransaction, organizationId: string, disciplineId: string, name: string, userId: string,
) {
  await requireDiscipline(tx, organizationId, disciplineId);
  try {
    const league = await tx.league.create({ data: { organizationId, disciplineId, name } });
    await audit(tx, organizationId, { userId, entity: 'league', entityId: league.id, action: 'create', after: league });
    return league;
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('Ya existe una liga con ese nombre en la disciplina');
    throw err;
  }
}

export async function updateLeague(
  tx: TenantTransaction,
  organizationId: string,
  id: string,
  changes: { name?: string; active?: boolean },
  userId: string,
) {
  const before = await requireLeague(tx, organizationId, id);
  if (changes.active === false) {
    const open = await tx.enrollment.count({ where: { organizationId, leagueId: id, endedOn: null } });
    if (open > 0) throw conflict(`La liga tiene ${open} inscripciones vigentes: dalas de baja antes`);
  }
  try {
    const after = await tx.league.update({
      where: { organizationId_id: { organizationId, id } },
      data: { ...(changes.name ? { name: changes.name } : {}), ...(changes.active === false ? { deletedAt: new Date() } : {}) },
    });
    await audit(tx, organizationId, {
      userId, entity: 'league', entityId: id, action: changes.active === false ? 'deactivate' : 'update', before, after,
    });
    return after;
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('Ya existe una liga con ese nombre en la disciplina');
    throw err;
  }
}

// --- Temporadas ------------------------------------------------------------------------------

const serializeSeason = (s: { id: string; year: number; startsOn: Date; endsOn: Date }) => ({
  id: s.id, year: s.year, startsOn: formatDateOnly(s.startsOn), endsOn: formatDateOnly(s.endsOn),
});

export async function listSeasons(tx: TenantTransaction, organizationId: string) {
  const seasons = await tx.season.findMany({ where: { organizationId }, orderBy: { year: 'desc' } });
  return seasons.map(serializeSeason);
}

export async function requireSeason(tx: TenantTransaction, organizationId: string, id: string) {
  const season = await tx.season.findFirst({ where: { organizationId, id } });
  if (!season) throw notFound('Temporada inexistente');
  return season;
}

function seasonDates(year: number, input: { startsOn?: Date | null; endsOn?: Date | null }) {
  const defaults = defaultSeasonDates(year);
  const startsOn = input.startsOn ?? parseDateOnly(defaults.startsOn, 'startsOn');
  const endsOn = input.endsOn ?? parseDateOnly(defaults.endsOn, 'endsOn');
  if (endsOn <= startsOn) throw badRequest('La fecha de fin tiene que ser posterior a la de inicio');
  return { startsOn, endsOn };
}

/** Crea la temporada de un año. Sin fechas, va de marzo a diciembre. */
export async function createSeason(
  tx: TenantTransaction,
  organizationId: string,
  input: { year: number; startsOn?: Date | null; endsOn?: Date | null },
  userId: string,
) {
  try {
    const season = await tx.season.create({
      data: { organizationId, year: input.year, ...seasonDates(input.year, input) },
    });
    await audit(tx, organizationId, { userId, entity: 'season', entityId: season.id, action: 'create', after: season });
    return serializeSeason(season);
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict(`Ya existe la temporada ${input.year}`);
    throw err;
  }
}

export async function updateSeason(
  tx: TenantTransaction,
  organizationId: string,
  id: string,
  input: { startsOn?: Date; endsOn?: Date },
  userId: string,
) {
  const before = await requireSeason(tx, organizationId, id);
  const dates = seasonDates(before.year, {
    startsOn: input.startsOn ?? before.startsOn, endsOn: input.endsOn ?? before.endsOn,
  });
  const after = await tx.season.update({ where: { organizationId_id: { organizationId, id } }, data: dates });
  await audit(tx, organizationId, { userId, entity: 'season', entityId: id, action: 'update', before, after });
  return serializeSeason(after);
}

/**
 * Temporada vigente a una fecha: la que la contiene; si está entre dos (enero y febrero), la
 * última que ya empezó; si todavía no empezó ninguna, la primera. `null` si no hay ninguna.
 */
export async function currentSeason(tx: TenantTransaction, organizationId: string, today: string = todayInArgentina()) {
  const [row] = await tx.$queryRaw<{ id: string; year: number }[]>`
    SELECT id, year FROM seasons WHERE organization_id = ${organizationId}::uuid
    ORDER BY (starts_on <= ${today}::date AND ends_on >= ${today}::date) DESC,
             (starts_on <= ${today}::date) DESC,
             CASE WHEN starts_on <= ${today}::date THEN starts_on END DESC,
             starts_on ASC
    LIMIT 1`;
  return row ?? null;
}

// --- Tabla de equivalencias ------------------------------------------------------------------

export interface NewEquivalence {
  name: string;
  birthYearFrom: number;
  birthYearTo: number;
}

const serializeEquivalence = (e: {
  id: string; name: string; birthYearFrom: number; birthYearTo: number; status: string;
}) => ({ id: e.id, name: e.name, birthYearFrom: e.birthYearFrom, birthYearTo: e.birthYearTo, status: e.status });

function assertYears(input: { birthYearFrom: number; birthYearTo: number }) {
  if (input.birthYearTo < input.birthYearFrom) throw badRequest('El año de nacimiento «hasta» no puede ser anterior al «desde»');
}

function assertNoOverlap(rows: NewEquivalence[]) {
  const overlap = findOverlap(rows);
  if (overlap) {
    throw conflict(`"${overlap[0].name}" y "${overlap[1].name}" cubren algún mismo año de nacimiento`);
  }
}

export async function listEquivalences(tx: TenantTransaction, organizationId: string, leagueId: string, seasonId: string) {
  await requireLeague(tx, organizationId, leagueId);
  await requireSeason(tx, organizationId, seasonId);
  const rows = await tx.categoryEquivalence.findMany({
    where: { organizationId, leagueId, seasonId },
    orderBy: [{ birthYearFrom: 'desc' }, { name: 'asc' }],
  });
  return {
    status: rows.length === 0 ? 'EMPTY' : rows.every((r) => r.status === 'CONFIRMED') ? 'CONFIRMED' : 'DRAFT',
    categories: rows.map(serializeEquivalence),
  };
}

async function tableState(tx: TenantTransaction, organizationId: string, leagueId: string, seasonId: string) {
  const rows = await tx.categoryEquivalence.findMany({ where: { organizationId, leagueId, seasonId } });
  return { rows, confirmed: rows.length > 0 && rows.every((r) => r.status === 'CONFIRMED') };
}

/** Agrega una fila a una tabla en borrador. Una tabla confirmada no se edita: se reabre. */
export async function addEquivalence(
  tx: TenantTransaction,
  organizationId: string,
  leagueId: string,
  seasonId: string,
  input: NewEquivalence,
  userId: string,
) {
  await requireLeague(tx, organizationId, leagueId);
  await requireSeason(tx, organizationId, seasonId);
  assertYears(input);
  const { rows, confirmed } = await tableState(tx, organizationId, leagueId, seasonId);
  if (confirmed) throw conflict('La tabla está confirmada: reabrila para editarla');
  assertNoOverlap([...rows, input]);
  try {
    const row = await tx.categoryEquivalence.create({ data: { organizationId, leagueId, seasonId, ...input } });
    await audit(tx, organizationId, { userId, entity: 'category_equivalence', entityId: row.id, action: 'create', after: row });
    return serializeEquivalence(row);
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('Ya hay una categoría con ese nombre en la tabla');
    throw err;
  }
}

export async function updateEquivalence(
  tx: TenantTransaction,
  organizationId: string,
  id: string,
  changes: Partial<NewEquivalence>,
  userId: string,
) {
  const before = await tx.categoryEquivalence.findFirst({ where: { organizationId, id } });
  if (!before) throw notFound('Categoría inexistente');
  if (before.status === 'CONFIRMED') throw conflict('La tabla está confirmada: reabrila para editarla');
  const next = { ...before, ...changes };
  assertYears(next);
  const siblings = await tx.categoryEquivalence.findMany({
    where: { organizationId, leagueId: before.leagueId, seasonId: before.seasonId, id: { not: id } },
  });
  assertNoOverlap([...siblings, next]);
  try {
    const after = await tx.categoryEquivalence.update({
      where: { organizationId_id: { organizationId, id } },
      data: { name: next.name, birthYearFrom: next.birthYearFrom, birthYearTo: next.birthYearTo },
    });
    await audit(tx, organizationId, { userId, entity: 'category_equivalence', entityId: id, action: 'update', before, after });
    return serializeEquivalence(after);
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('Ya hay una categoría con ese nombre en la tabla');
    throw err;
  }
}

/** Quita una fila de una tabla en borrador. Las confirmadas no se borran nunca. */
export async function removeEquivalence(tx: TenantTransaction, organizationId: string, id: string, userId: string) {
  const before = await tx.categoryEquivalence.findFirst({ where: { organizationId, id } });
  if (!before) throw notFound('Categoría inexistente');
  if (before.status === 'CONFIRMED') throw conflict('La tabla está confirmada: reabrila para editarla');
  await tx.categoryEquivalence.delete({ where: { organizationId_id: { organizationId, id } } });
  await audit(tx, organizationId, { userId, entity: 'category_equivalence', entityId: id, action: 'remove', before });
}

/**
 * Cambio de temporada: copia la tabla de `fromSeason` a `toSeason` corrida `shiftYears` años
 * (por defecto, la diferencia entre ambas), como BORRADOR para revisar y confirmar. No mueve a
 * ningún socio: la categoría es derivada. No toca cargos ni inscripciones.
 */
export async function copyEquivalences(
  tx: TenantTransaction,
  organizationId: string,
  leagueId: string,
  input: { fromSeasonId: string; toSeasonId: string; shiftYears?: number },
  userId: string,
) {
  await requireLeague(tx, organizationId, leagueId);
  const [from, to] = await Promise.all([
    requireSeason(tx, organizationId, input.fromSeasonId),
    requireSeason(tx, organizationId, input.toSeasonId),
  ]);
  if (from.id === to.id) throw badRequest('La temporada de origen y la de destino tienen que ser distintas');
  const [source, target] = await Promise.all([
    tableState(tx, organizationId, leagueId, from.id),
    tableState(tx, organizationId, leagueId, to.id),
  ]);
  if (source.rows.length === 0) throw conflict('La temporada de origen no tiene tabla de equivalencias');
  if (target.rows.length > 0) throw conflict('La temporada de destino ya tiene tabla: editala en lugar de copiarla');
  const shiftYears = input.shiftYears ?? to.year - from.year;
  const shifted = shiftEquivalences(source.rows, shiftYears);
  await tx.categoryEquivalence.createMany({
    data: shifted.map((row) => ({ organizationId, leagueId, seasonId: to.id, ...row })),
  });
  await audit(tx, organizationId, {
    userId, entity: 'league', entityId: leagueId, action: 'copy-equivalences',
    after: { fromSeasonId: from.id, toSeasonId: to.id, shiftYears, count: shifted.length },
  });
  return listEquivalences(tx, organizationId, leagueId, to.id);
}

/** Confirma la tabla entera de una liga y temporada. Sin años que se pisen. */
export async function confirmEquivalences(
  tx: TenantTransaction, organizationId: string, leagueId: string, seasonId: string, userId: string,
) {
  await requireLeague(tx, organizationId, leagueId);
  await requireSeason(tx, organizationId, seasonId);
  const { rows, confirmed } = await tableState(tx, organizationId, leagueId, seasonId);
  if (rows.length === 0) throw conflict('La tabla está vacía');
  if (confirmed) return listEquivalences(tx, organizationId, leagueId, seasonId);
  assertNoOverlap(rows);
  await tx.categoryEquivalence.updateMany({
    where: { organizationId, leagueId, seasonId },
    data: { status: 'CONFIRMED', confirmedAt: new Date(), confirmedByUserId: userId },
  });
  await audit(tx, organizationId, {
    userId, entity: 'league', entityId: leagueId, action: 'confirm-equivalences', after: { seasonId, count: rows.length },
  });
  return listEquivalences(tx, organizationId, leagueId, seasonId);
}

/** Reabre una tabla confirmada para corregirla. Queda auditado; las categorías derivadas dejan de verse hasta confirmarla de nuevo. */
export async function reopenEquivalences(
  tx: TenantTransaction, organizationId: string, leagueId: string, seasonId: string, userId: string,
) {
  await requireLeague(tx, organizationId, leagueId);
  await requireSeason(tx, organizationId, seasonId);
  const { rows, confirmed } = await tableState(tx, organizationId, leagueId, seasonId);
  if (!confirmed) throw conflict('La tabla no está confirmada');
  await tx.categoryEquivalence.updateMany({
    where: { organizationId, leagueId, seasonId },
    data: { status: 'DRAFT', confirmedAt: null, confirmedByUserId: null },
  });
  await audit(tx, organizationId, {
    userId, entity: 'league', entityId: leagueId, action: 'reopen-equivalences', after: { seasonId, count: rows.length },
  });
  return listEquivalences(tx, organizationId, leagueId, seasonId);
}
