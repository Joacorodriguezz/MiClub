import type { CSSProperties } from 'react';
import { Crest, Money } from '../../shared/components/ui';
import { clubTheme } from '../../shared/utils/theme';

const COLORS = [
  ['Rojo', '#c8102e'], ['Bordó', '#6d1530'], ['Naranja', '#e8590c'], ['Amarillo', '#ffd200'], ['Verde', '#0d4a34'],
  ['Celeste', '#75b2dd'], ['Azul', '#123f8c'], ['Violeta', '#4f2a7f'], ['Negro', '#1c1d1f'], ['Blanco', '#ffffff'],
] as const;

/** Elegir el color del club, con una muestra de cómo queda antes de guardarlo. */
export function ColorField({ name, value, onChange, disabled }: {
  name: string; value: string | null; onChange: (color: string) => void; disabled?: boolean;
}) {
  const custom = value !== null && !COLORS.some(([, color]) => color === value);
  return (
    <fieldset className="colors" disabled={disabled}>
      <legend>Color del club</legend>
      <small>Tiñe el panel y la página donde pagan los socios.</small>
      <div className="swatches">
        {COLORS.map(([label, color]) => (
          <label key={color}>
            <input type="radio" name="club-color" required={value === null} checked={value === color} onChange={() => onChange(color)} />
            <i style={{ background: color }} />{label}
          </label>
        ))}
        <label className={custom ? 'on' : undefined}>
          <input type="color" value={value ?? '#0d4a34'} onChange={(e) => onChange(e.target.value)} />
          <i style={custom ? { background: value } : undefined} className={custom ? undefined : 'any'} />Otro
        </label>
      </div>
      {value && (
        <div className="color-preview" style={clubTheme(value) as CSSProperties} aria-hidden="true">
          <div className="pay-club"><Crest name={name || 'Mi Club'} size={36} /><p>{name || 'Tu club'}</p></div>
          <div><Money cents={1_500_000} strong /><span className="button">Pagar</span></div>
        </div>
      )}
    </fieldset>
  );
}
