/** Un plantel: una categoría deportiva de una liga. `category` null: en la lista, quienes no tienen; al asignar, toda la liga. */
export interface SquadRef { leagueId: string; category: string | null }
export interface Squad extends SquadRef { leagueName: string; disciplineId: string; disciplineName: string; players: number }
export interface Player {
  id: string; firstName: string; lastName: string; birthDate: string | null; position: string | null;
  emergencyName: string | null; emergencyRelation: string | null; emergencyPhone: string | null;
}

export const NO_CATEGORY = 'Sin categoría';

export const squadPath = ({ leagueId, category }: SquadRef) =>
  `/planteles/${leagueId}${category === null ? '' : `?categoria=${encodeURIComponent(category)}`}`;

export const measurementsPath = (squad: SquadRef) => squadPath(squad).replace(squad.leagueId, `${squad.leagueId}/mediciones`);

/** Edad en años cumplidos a una fecha, las dos `YYYY-MM-DD`. */
export function ageOn(birthDate: string, on: string): number {
  return Number(on.slice(0, 4)) - Number(birthDate.slice(0, 4)) - (on.slice(5, 10) < birthDate.slice(5, 10) ? 1 : 0);
}

const same = (a: SquadRef, b: SquadRef) => a.leagueId === b.leagueId && (a.category ?? '').toLowerCase() === (b.category ?? '').toLowerCase();
export const isChosen = (chosen: readonly SquadRef[], squad: SquadRef) => chosen.some((c) => same(c, squad));

/** Tilda o destilda un plantel. «Toda la liga» reemplaza a sus categorías: si no, destildarla dejaría algunas sin avisar. */
export function choose(chosen: readonly SquadRef[], squad: SquadRef, on: boolean): SquadRef[] {
  const rest = chosen.filter((c) => !same(c, squad) && !(on && squad.category === null && c.leagueId === squad.leagueId));
  return on ? [...rest, { leagueId: squad.leagueId, category: squad.category }] : rest;
}

export interface LeagueSquads { leagueId: string; name: string; categories: string[] }

/** Lo que se puede asignar, por liga. Suma lo ya asignado que no está esta temporada: si no se viera, no se podría quitar. */
export function byLeague(squads: readonly Squad[], chosen: readonly SquadRef[]): LeagueSquads[] {
  const leagues = new Map<string, LeagueSquads>();
  for (const s of squads) {
    const league = leagues.get(s.leagueId) ?? { leagueId: s.leagueId, name: `${s.disciplineName}, ${s.leagueName}`, categories: [] };
    if (s.category !== null) league.categories.push(s.category);
    leagues.set(s.leagueId, league);
  }
  for (const c of chosen) {
    const league = leagues.get(c.leagueId) ?? { leagueId: c.leagueId, name: 'Liga sin categorías esta temporada', categories: [] };
    if (c.category !== null && !league.categories.some((name) => name.toLowerCase() === c.category!.toLowerCase())) league.categories.push(c.category);
    leagues.set(c.leagueId, league);
  }
  return [...leagues.values()];
}
