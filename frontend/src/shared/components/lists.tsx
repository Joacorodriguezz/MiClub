import type { ReactNode } from 'react';
import { CloseIcon } from './icons';

/** Buscador y botón de filtros, con los filtros puestos siempre a la vista. */
export function SearchBar({ value, onChange, onFilters, children }: { value: string; onChange: (text: string) => void; onFilters: () => void; children?: ReactNode }) {
  return (
    <div className="bar">
      <input className="search" type="search" aria-label="Buscar por nombre o DNI" aria-keyshortcuts="/" placeholder="Buscar por nombre o DNI" autoComplete="off" enterKeyHint="search" value={value} onChange={(e) => onChange(e.target.value)} />
      <button type="button" className="secondary" onClick={onFilters}>Filtros</button>
      {children}
    </div>
  );
}

export const Chips = ({ chips }: { chips: { text: string; remove: () => void }[] }) => chips.length === 0 ? null : (
  <div className="chips">
    {chips.map(({ text, remove }) => <button key={text} type="button" aria-label={`Quitar filtro ${text}`} onClick={remove}>{text}<CloseIcon size={14} /></button>)}
  </div>
);
