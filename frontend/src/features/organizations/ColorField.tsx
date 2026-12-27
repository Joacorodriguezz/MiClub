import type { CSSProperties } from 'react';
import { ClubLine } from '../../shared/components/ui';
import { shortMonth } from '../../shared/utils/format';
import { clubTheme } from '../../shared/utils/theme';

const COLORS = [
  ['Rojo', '#c8102e'], ['Bordó', '#6d1530'], ['Naranja', '#e8590c'], ['Amarillo', '#ffd200'], ['Verde', '#0d4a34'],
  ['Celeste', '#75b2dd'], ['Azul', '#123f8c'], ['Violeta', '#4f2a7f'], ['Negro', '#1c1d1f'], ['Blanco', '#ffffff'],
] as const;

export interface ClubColors { color: string | null; secondaryColor: string | null }

/** Los colores del club, con una muestra de cómo quedan antes de guardarlos. El segundo es opcional. */
export function ColorField({ name, value, onChange, disabled }: { name: string; value: ClubColors; onChange: (colors: ClubColors) => void; disabled?: boolean }) {
  const { color, secondaryColor } = value;
  return (
    <>
      <Swatches group="club-color" legend="Color principal" required value={color} disabled={disabled} onChange={(next) => onChange({ ...value, color: next })} />
      <Swatches group="club-color-2" legend="Segundo color" hint="Si no elegís uno, usamos un tono más oscuro del principal." value={secondaryColor} disabled={disabled}
        onChange={(next) => onChange({ ...value, secondaryColor: next })} />
      {color && (
        <div className="color-preview" style={clubTheme(color, secondaryColor) as CSSProperties} aria-hidden="true">
          <div className="band"><ClubLine name={name || 'Tu club'} /></div>
          <ol className="year">
            {[7, 8, 9, 10, 11, 12].map((month) => (
              <li key={month} className={month > 10 ? 'c-DUE' : 'c-PAID'}>
                <span className="month">{shortMonth(month)}</span><span className="inside">{month > 10 ? <b className="num">15.000</b> : <i className="stamp">{month - 3}</i>}</span>
              </li>
            ))}
          </ol>
          <span className="button">Pagar</span>
        </div>
      )}
    </>
  );
}

function Swatches({ group, legend, hint, required, value, onChange, disabled }: {
  group: string; legend: string; hint?: string; required?: boolean; value: string | null; onChange: (color: string | null) => void; disabled?: boolean;
}) {
  const custom = value !== null && !COLORS.some(([, color]) => color === value);
  return (
    <fieldset disabled={disabled}>
      <legend>{legend}</legend>
      {hint && <small>{hint}</small>}
      <div className="swatches">
        {!required && <label><input type="radio" name={group} checked={value === null} onChange={() => onChange(null)} /><i className="none" />Ninguno</label>}
        {COLORS.map(([label, color]) => (
          <label key={color}>
            <input type="radio" name={group} required={required && value === null} checked={value === color} onChange={() => onChange(color)} />
            <i style={{ background: color }} />{label}
          </label>
        ))}
        <label className={custom ? 'on' : undefined}>
          <input type="color" value={value ?? '#24282d'} onChange={(e) => onChange(e.target.value)} />
          <i style={custom ? { background: value } : undefined} className={custom ? undefined : 'any'} />Otro
        </label>
      </div>
    </fieldset>
  );
}
