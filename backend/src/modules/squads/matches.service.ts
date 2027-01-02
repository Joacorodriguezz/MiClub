import { type Match, type MatchPlayer, type MatchSubstitution, type MatchVenue, Prisma } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { badRequest, conflict, notFound } from '../../shared/errors/http-error';
import { formatDateOnly, parseDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { audit } from '../audit/audit.service';
import { currentSeason } from '../sports/sports.service';
import { type Lineup, lineupProblem, type MatchRules, playedTime } from './lineup';
import { covers, listSquads, playing, same, type SquadRef, type SquadScope } from './squads.service';

/** Partidos de los planteles. Cada función recibe el alcance de quien llama: un partido ajeno es «inexistente». */

export interface MatchData extends MatchRules {
  playedOn: Date;
  opponent: string;
  venue: MatchVenue;
  ownScore: number | null;
  opponentScore: number | null;
}

const active = { players: { where: { removedAt: null } }, substitutions: { where: { removedAt: null }, orderBy: { position: 'asc' } } } satisfies Prisma.MatchInclude;
type FullMatch = Match & { players: MatchPlayer[]; substitutions: MatchSubstitution[] };

const lineupOf = (m: FullMatch): Lineup => ({
  players: m.players.map(({ personId, starter, manualMinutes }) => ({ personId, starter, manualMinutes })),
  substitutions: m.substitutions.map(({ minute, outPersonId, inPersonId }) => ({ minute, outPersonId, inPersonId })),
});
const summary = (m: Match) => ({
  id: m.id, leagueId: m.leagueId, category: m.category, playedOn: formatDateOnly(m.playedOn), opponent: m.opponent, venue: m.venue,
  ownScore: m.ownScore, opponentScore: m.opponentScore,
});
/** Lo que queda en la auditoría de un partido. */
const snapshot = (m: FullMatch) => ({
  ...summary(m), minutes: m.minutes, starters: m.starters, maxSubstitutions: m.maxSubstitutions, reentry: m.reentry, ...lineupOf(m),
});

function checkDate(playedOn: Date) {
  const latest = `${Number(todayInArgentina().slice(0, 4)) + 1}-12-31`;
  if (formatDateOnly(playedOn) < '2000-01-01' || formatDateOnly(playedOn) > latest) throw badRequest('Revisá el año del partido');
}

async function findMatch(tx: TenantTransaction, organizationId: string, scope: SquadScope, id: string): Promise<FullMatch> {
  const match = await tx.match.findFirst({ where: { organizationId, id, voidedAt: null }, include: active });
  if (!match || !covers(scope, match)) throw notFound('Partido inexistente');
  return match;
}

const inYear = (year: number) => ({ gte: parseDateOnly(`${year}-01-01`, 'fecha'), lte: parseDateOnly(`${year}-12-31`, 'fecha') });

/** Partidos de un plantel en un año, y cuánto lleva jugado cada uno. Los que todavía no se jugaron no suman. */
export async function listMatches(tx: TenantTransaction, organizationId: string, scope: SquadScope, squad: SquadRef, asked?: number) {
  if (!covers(scope, squad)) throw notFound('Plantel inexistente');
  const today = todayInArgentina();
  const year = asked ?? Number(today.slice(0, 4));
  const where = { organizationId, leagueId: squad.leagueId, voidedAt: null };
  const [all, dates, league] = await Promise.all([
    tx.match.findMany({ where: { ...where, playedOn: inYear(year) }, include: active, orderBy: [{ playedOn: 'desc' }, { createdAt: 'desc' }] }),
    tx.match.findMany({ where, select: { playedOn: true, category: true } }),
    tx.league.findFirst({ where: { organizationId, id: squad.leagueId }, include: { discipline: true } }),
  ]);
  const ours = (m: { category: string | null }) => same(m.category, squad.category);
  const matches = all.filter(ours);
  const totals = new Map<string, { personId: string; matches: number; minutes: number }>();
  for (const m of matches) {
    if (formatDateOnly(m.playedOn) > today) continue;
    for (const p of playedTime(m, lineupOf(m))) {
      if (!p.played) continue;
      const t = totals.get(p.personId) ?? { personId: p.personId, matches: 0, minutes: 0 };
      totals.set(p.personId, { ...t, matches: t.matches + 1, minutes: t.minutes + (p.minutes ?? 0) });
    }
  }
  return {
    year,
    years: [...new Set([year, Number(today.slice(0, 4)), ...dates.filter(ours).map((m) => Number(formatDateOnly(m.playedOn).slice(0, 4)))])].sort((a, b) => b - a),
    rules: league && rulesOf(league.discipline),
    matches: matches.map(summary),
    totals: [...totals.values()],
  };
}

interface DisciplineRules { matchMinutes: number | null; matchStarters: number | null; matchMaxSubstitutions: number | null; matchReentry: boolean }
const rulesOf = (d: DisciplineRules): MatchRules =>
  ({ minutes: d.matchMinutes, starters: d.matchStarters, maxSubstitutions: d.matchMaxSubstitutions, reentry: d.matchReentry });

/** Con `requestId`, reenviar el mismo formulario (se cortó la conexión) devuelve el partido ya creado en vez de otro. */
export async function createMatch(
  tx: TenantTransaction, organizationId: string, scope: SquadScope, squad: SquadRef, data: MatchData, userId: string, requestId: string | null,
) {
  checkDate(data.playedOn);
  const found = (await listSquads(tx, organizationId, scope)).find((s) => s.leagueId === squad.leagueId && same(s.category, squad.category));
  if (!found) throw notFound('Plantel inexistente');
  const values = { ...data, leagueId: found.leagueId, category: found.category, createdByUserId: userId };
  const [created] = await tx.match.createManyAndReturn({ data: { ...values, organizationId, requestId }, skipDuplicates: true });
  if (!created) {
    const sent = await tx.match.findFirst({ where: { ...values, organizationId, requestId, voidedAt: null }, select: { id: true } });
    if (!sent) throw conflict('Este partido ya se había guardado con otros datos. Actualizá la pantalla y corregilo desde la lista');
    return sent;
  }
  const match = await findMatch(tx, organizationId, scope, created.id);
  await audit(tx, organizationId, { userId, entity: 'match', entityId: match.id, action: 'create', after: snapshot(match) });
  return { id: match.id };
}

interface Candidate { id: string; firstName: string; lastName: string; position: string | null; category: string | null }

/** A quiénes se puede citar: los de la misma liga que están a cargo de quien llama (un Sub 12 puede subir al Sub 14). */
async function candidates(tx: TenantTransaction, organizationId: string, scope: SquadScope, leagueId: string): Promise<Candidate[]> {
  const today = todayInArgentina();
  const seasonId = (await currentSeason(tx, organizationId, today))?.id ?? null;
  const rows = await tx.$queryRaw<Candidate[]>`
    WITH playing AS MATERIALIZED (${playing(organizationId, seasonId, today)})
    SELECT DISTINCT ON (p.last_name, p.first_name, p.id) p.id, p.first_name AS "firstName", p.last_name AS "lastName", pl.position, pl.category
    FROM playing pl JOIN people p ON p.organization_id = ${organizationId}::uuid AND p.id = pl.person_id
    WHERE pl.league_id = ${leagueId}::uuid ORDER BY p.last_name, p.first_name, p.id`;
  return rows.filter((r) => covers(scope, { leagueId, category: r.category }));
}

export async function getMatch(tx: TenantTransaction, organizationId: string, scope: SquadScope, id: string) {
  const match = await findMatch(tx, organizationId, scope, id);
  const lineup = lineupOf(match);
  const [people, available, league] = await Promise.all([
    tx.person.findMany({ where: { organizationId, id: { in: lineup.players.map((p) => p.personId) } }, select: { id: true, firstName: true, lastName: true } }),
    candidates(tx, organizationId, scope, match.leagueId),
    tx.league.findFirstOrThrow({ where: { organizationId, id: match.leagueId }, select: { name: true, discipline: { select: { name: true } } } }),
  ]);
  const played = new Map(playedTime(match, lineup).map((p) => [p.personId, p]));
  const names = new Map(people.map((p) => [p.id, p]));
  return {
    ...summary(match), version: match.version, leagueName: league.name, disciplineName: league.discipline.name,
    minutes: match.minutes, starters: match.starters, maxSubstitutions: match.maxSubstitutions, reentry: match.reentry,
    players: lineup.players
      .map((p) => ({ ...p, firstName: names.get(p.personId)!.firstName, lastName: names.get(p.personId)!.lastName, played: played.get(p.personId)!.played, playedMinutes: played.get(p.personId)!.minutes }))
      .sort((a, b) => Number(b.starter) - Number(a.starter) || `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`, 'es')),
    substitutions: lineup.substitutions,
    candidates: available,
  };
}

/** Guarda el partido entero. `version` es la que se estaba viendo: si otra persona lo cambió, no la pisa. */
export async function saveMatch(
  tx: TenantTransaction, organizationId: string, scope: SquadScope, id: string, version: number, data: MatchData, lineup: Lineup, userId: string,
) {
  checkDate(data.playedOn);
  const before = await findMatch(tx, organizationId, scope, id);
  const claimed = await tx.match.updateMany({ where: { organizationId, id, version, voidedAt: null }, data: { ...data, version: version + 1 } });
  if (claimed.count === 0) throw conflict('Otra persona cambió este partido. Actualizá la pantalla y volvé a intentar');

  const wanted = new Set(lineup.players.map((p) => p.personId));
  const already = new Set(before.players.map((p) => p.personId));
  if ([...wanted].some((personId) => !already.has(personId))) {
    const allowed = new Set((await candidates(tx, organizationId, scope, before.leagueId)).map((c) => c.id));
    if ([...wanted].some((personId) => !already.has(personId) && !allowed.has(personId))) throw badRequest('Hay un jugador que no es de tus planteles en esta liga');
  }
  // Sin tiempo de juego no hay minutos: si se saca la duración, no quedan números sueltos.
  const clean: Lineup = data.minutes !== null ? lineup : {
    players: lineup.players.map((p) => ({ ...p, manualMinutes: null })), substitutions: lineup.substitutions.map((s) => ({ ...s, minute: null })),
  };
  const people = await tx.person.findMany({ where: { organizationId, id: { in: [...wanted] } }, select: { id: true, firstName: true, lastName: true } });
  const names = new Map(people.map((p) => [p.id, `${p.firstName} ${p.lastName}`]));
  const problem = lineupProblem(data, clean, (personId) => names.get(personId) ?? 'Alguien');
  if (problem) throw badRequest(problem);

  const now = new Date();
  await tx.matchPlayer.updateMany({ where: { organizationId, matchId: id, removedAt: null, personId: { notIn: [...wanted] } }, data: { removedAt: now } });
  for (const p of clean.players) {
    const was = before.players.find((b) => b.personId === p.personId);
    if (was && was.starter === p.starter && was.manualMinutes === p.manualMinutes) continue;
    const values = { starter: p.starter, manualMinutes: p.manualMinutes };
    await tx.matchPlayer.upsert({
      where: { organizationId_matchId_personId: { organizationId, matchId: id, personId: p.personId } },
      create: { organizationId, matchId: id, personId: p.personId, ...values }, update: { ...values, removedAt: null },
    });
  }
  if (JSON.stringify(clean.substitutions) !== JSON.stringify(lineupOf(before).substitutions)) {
    await tx.matchSubstitution.updateMany({ where: { organizationId, matchId: id, removedAt: null }, data: { removedAt: now } });
    await tx.matchSubstitution.createMany({ data: clean.substitutions.map((s, position) => ({ ...s, organizationId, matchId: id, position })) });
  }
  const after = await findMatch(tx, organizationId, scope, id);
  await audit(tx, organizationId, { userId, entity: 'match', entityId: id, action: 'update', before: snapshot(before), after: snapshot(after) });
}

/** Se cargó por error: deja de verse y de sumar minutos, pero queda. */
export async function voidMatch(tx: TenantTransaction, organizationId: string, scope: SquadScope, id: string, userId: string) {
  const before = await findMatch(tx, organizationId, scope, id);
  const { count } = await tx.match.updateMany({
    where: { organizationId, id, voidedAt: null }, data: { voidedAt: new Date(), voidedByUserId: userId, version: { increment: 1 } },
  });
  if (count === 0) throw notFound('Partido inexistente');
  await audit(tx, organizationId, { userId, entity: 'match', entityId: id, action: 'void', before: snapshot(before) });
}

/** Partidos de un jugador en un año, solo los de planteles que quien llama puede ver. */
export async function playerMatches(tx: TenantTransaction, organizationId: string, scope: SquadScope, personId: string, asked?: number) {
  const today = todayInArgentina();
  const year = asked ?? Number(today.slice(0, 4));
  const seasonId = (await currentSeason(tx, organizationId, today))?.id ?? null;
  const [squads, matches, person] = await Promise.all([
    tx.$queryRaw<SquadRef[]>`
      SELECT pl.league_id AS "leagueId", pl.category FROM (${playing(organizationId, seasonId, today)}) pl WHERE pl.person_id = ${personId}::uuid`,
    tx.match.findMany({
      where: { organizationId, voidedAt: null, players: { some: { personId, removedAt: null } } },
      include: { ...active, league: { select: { name: true, discipline: { select: { name: true } } } } }, orderBy: [{ playedOn: 'desc' }, { createdAt: 'desc' }],
    }),
    tx.person.findFirst({ where: { organizationId, id: personId }, select: { firstName: true, lastName: true } }),
  ]);
  const visible = matches.filter((m) => covers(scope, m));
  if (!person || (scope !== 'all' && visible.length === 0 && !squads.some((s) => covers(scope, s)))) throw notFound('Jugador inexistente');
  const yearOf = (m: Match) => Number(formatDateOnly(m.playedOn).slice(0, 4));
  return {
    ...person, year,
    years: [...new Set([year, Number(today.slice(0, 4)), ...visible.map(yearOf)])].sort((a, b) => b - a),
    matches: visible.filter((m) => yearOf(m) === year && formatDateOnly(m.playedOn) <= today).map((m) => {
      const time = playedTime(m, lineupOf(m)).find((p) => p.personId === personId)!;
      return {
        ...summary(m), leagueName: m.league.name, disciplineName: m.league.discipline.name,
        starter: m.players.find((p) => p.personId === personId)!.starter, played: time.played, playedMinutes: time.minutes,
      };
    }),
  };
}

export async function getMatchRules(tx: TenantTransaction, organizationId: string, disciplineId: string): Promise<MatchRules> {
  const discipline = await tx.discipline.findFirst({ where: { organizationId, id: disciplineId, deletedAt: null } });
  if (!discipline) throw notFound('Disciplina inexistente');
  return rulesOf(discipline);
}

/** Rige para los partidos nuevos: los ya cargados guardan las reglas con las que se jugaron. */
export async function setMatchRules(tx: TenantTransaction, organizationId: string, disciplineId: string, rules: MatchRules, userId: string) {
  const before = await getMatchRules(tx, organizationId, disciplineId);
  await tx.discipline.update({
    where: { organizationId_id: { organizationId, id: disciplineId } },
    data: { matchMinutes: rules.minutes, matchStarters: rules.starters, matchMaxSubstitutions: rules.maxSubstitutions, matchReentry: rules.reentry },
  });
  await audit(tx, organizationId, { userId, entity: 'discipline', entityId: disciplineId, action: 'match-rules', before, after: rules });
}
