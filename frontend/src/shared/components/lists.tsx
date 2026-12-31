import type { ReactNode } from 'react';
import { CloseIcon } from './icons';
import { Field } from './ui';

/** Buscador y botón de filtros, con los filtros puestos siempre a la vista. */
export function SearchBar({ value, onChange, onFilters, children }: { value: string; onChange: (text: string) => void; onFilters: () => void; children?: ReactNode }) {
  return (
    <div className="bar">
      <input className="search" type="search" aria-label="Buscar por nombre o DNI" aria-keyshortcuts="/" placeholder="Nombre o DNI" autoComplete="off" enterKeyHint="search" value={value} onChange={(e) => onChange(e.target.value)} />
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

/** Un filtro de la ventana «Filtros». */
export const Pick = ({ label, all = 'Todos', value, options, onChange }: { label: string; all?: string; value: string; options: readonly (readonly [string, string])[]; onChange: (value: string) => void }) => (
  <Field label={label}><select value={value} onChange={(e) => onChange(e.target.value)}><option value="">{all}</option>{options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}</select></Field>
);
