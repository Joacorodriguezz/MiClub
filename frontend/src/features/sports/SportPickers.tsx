import type { SportInUse } from '../../shared/types/api';
import { NONE, sportFilter } from './sportFilter';

/** Disciplina y categoría, siempre a la vista. Los usan Socios y Deudores, para que se filtre igual en los dos. */
export function SportPickers({ params, set, inUse }: { params: URLSearchParams; set: (changes: Record<string, string>) => void; inUse: readonly SportInUse[] }) {
  if (inUse.length === 0) return null;
  const { discipline, category, names } = sportFilter(params, inUse);
  return (
    <div className="pickers">
      <select aria-label="Disciplina" value={discipline} onChange={(e) => set({ disciplina: e.target.value, liga: '', categoria: '' })}>
        <option value="">Toda disciplina</option>
        {[...new Map(inUse.map((s) => [s.disciplineId, s.disciplineName]))].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        <option value={NONE}>Sin disciplina</option>
      </select>
      <select aria-label="Categoría" value={category} disabled={discipline === NONE} onChange={(e) => set({ categoria: e.target.value })}>
        <option value="">Toda categoría</option>
        {names.map((name) => <option key={name} value={name}>{name}</option>)}
        <option value={NONE}>Sin categoría</option>
      </select>
    </div>
  );
}
