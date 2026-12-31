import type { SportInUse } from '../../shared/types/api';

/** Valor de «sin disciplina» o «sin categoría» en la dirección. No puede ser el nombre de una categoría. */
export const NONE = '-';

/** Disciplina, liga y categoría elegidas en la dirección, con las opciones que quedan. La liga solo vale dentro de una disciplina. */
export function sportFilter(params: URLSearchParams, inUse: readonly SportInUse[]) {
  const discipline = params.get('disciplina') ?? '';
  const category = discipline === NONE ? '' : params.get('categoria') ?? '';
  const played = inUse.filter((s) => !discipline || s.disciplineId === discipline);
  const leagues = discipline ? new Map(played.map((s) => [s.leagueId, s.leagueName])) : new Map<string, string>();
  const league = leagues.has(params.get('liga') ?? '') ? params.get('liga')! : '';
  const names = [...new Set(played.filter((s) => !league || s.leagueId === league).flatMap((s) => s.category ?? []))]
    .sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
  return { discipline, category, leagues, league, names };
}
