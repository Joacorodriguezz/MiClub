import type { SquadRef } from './squads';

export type Venue = 'HOME' | 'AWAY' | 'NEUTRAL';
export const VENUES: { value: Venue; label: string }[] = [{ value: 'HOME', label: 'Local' }, { value: 'AWAY', label: 'Visitante' }, { value: 'NEUTRAL', label: 'Neutral' }];

/** `minutes` null: no se juega por tiempo. Los otros dos, null: sin límite. */
export interface MatchRules { minutes: number | null; starters: number | null; maxSubstitutions: number | null; reentry: boolean }
export interface MatchSummary extends SquadRef { id: string; playedOn: string; opponent: string; venue: Venue; ownScore: number | null; opponentScore: number | null }
export interface SquadMatches { year: number; years: number[]; rules: MatchRules | null; matches: MatchSummary[]; totals: { personId: string; matches: number; minutes: number }[] }
export interface LineupPlayer { personId: string; firstName: string; lastName: string; starter: boolean; manualMinutes: number | null; played: boolean; playedMinutes: number | null }
export interface Substitution { minute: number | null; outPersonId: string; inPersonId: string }
export interface Candidate { id: string; firstName: string; lastName: string; position: string | null; category: string | null }
export interface Match extends MatchSummary, MatchRules {
  version: number; leagueName: string; disciplineName: string; players: LineupPlayer[]; substitutions: Substitution[]; candidates: Candidate[];
}
export interface PlayerMatches {
  firstName: string; lastName: string; year: number; years: number[];
  matches: (MatchSummary & { leagueName: string; disciplineName: string; starter: boolean; played: boolean; playedMinutes: number | null })[];
}

export const matchPath = (id: string) => `/planteles/partido/${id}`;
export const venueName = (venue: Venue) => VENUES.find((v) => v.value === venue)!.label;

/** «Ganó 2 a 1», o qué falta. */
export function resultText(m: Pick<MatchSummary, 'ownScore' | 'opponentScore' | 'playedOn'>, today: string): string {
  if (m.ownScore === null || m.opponentScore === null) return m.playedOn > today ? 'Por jugar' : 'Sin resultado';
  const verb = m.ownScore > m.opponentScore ? 'Ganó' : m.ownScore < m.opponentScore ? 'Perdió' : 'Empató';
  return `${verb} ${m.ownScore} a ${m.opponentScore}`;
}

/** Lo que espera la API al guardar. */
export function matchBody(m: Match, changes: Partial<Pick<Match, 'players' | 'substitutions'>> & object = {}) {
  const { version, playedOn, opponent, venue, ownScore, opponentScore, minutes, starters, maxSubstitutions, reentry, players, substitutions } = { ...m, ...changes };
  return {
    version, playedOn, opponent, venue, ownScore, opponentScore, minutes, starters, maxSubstitutions, reentry,
    players: players.map(({ personId, starter, manualMinutes }) => ({ personId, starter, manualMinutes })), substitutions,
  };
}

/** Quiénes están en la cancha después de los cambios cargados: los que pueden salir en el próximo. */
export function onField(m: Pick<Match, 'players' | 'substitutions'>): Set<string> {
  const field = new Set(m.players.filter((p) => p.starter).map((p) => p.personId));
  for (const s of m.substitutions) { field.delete(s.outPersonId); field.add(s.inPersonId); }
  return field;
}

/** Quiénes pueden entrar. Sin reingreso, no vuelve quien ya salió. */
export function canEnter(m: Pick<Match, 'players' | 'substitutions' | 'reentry'>): string[] {
  const field = onField(m);
  const left = new Set(m.substitutions.map((s) => s.outPersonId));
  return m.players.map((p) => p.personId).filter((id) => !field.has(id) && (m.reentry || !left.has(id)));
}

export const byMinute = (list: readonly Substitution[]) => [...list].sort((a, b) => (a.minute ?? 0) - (b.minute ?? 0));

/** Número de un campo opcional: vacío es null. */
export const numberOrNull = (value: FormDataEntryValue | null): number | null => (value === null || String(value).trim() === '' ? null : Number(value));

/** Las reglas en una frase. */
export function rulesText(r: MatchRules): string {
  if (r.minutes === null && r.starters === null && r.maxSubstitutions === null && !r.reentry) return 'Sin definir: los partidos se cargan sin duración ni minutos jugados.';
  return [
    r.minutes === null ? 'No se juega por tiempo' : `Dura ${r.minutes} minutos`,
    r.starters === null ? '' : r.starters === 1 ? '1 titular' : `${r.starters} titulares`,
    r.maxSubstitutions === null ? 'cambios sin límite' : r.maxSubstitutions === 1 ? 'un solo cambio' : `hasta ${r.maxSubstitutions} cambios`,
    r.reentry ? 'quien sale puede volver a entrar' : 'quien sale no vuelve a entrar',
  ].filter(Boolean).join(', ') + '.';
}
