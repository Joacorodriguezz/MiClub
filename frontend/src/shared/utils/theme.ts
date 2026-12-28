/**
 * Del color del club sale el resto de la paleta. El club elige cualquiera, así que el texto
 * que va encima y el tono de los links se calculan para que siempre se puedan leer (AA).
 * Verde, rosa y amarillo de los estados no cambian: significan pagado, vencido y por hacer.
 */
type Rgb = [number, number, number];

const INK = '#1c1d1f';
const WHITE = '#ffffff';
/** Un poco más que el 4,5 de AA: deja margen para los fondos al pasar el mouse. */
const ON_COLOR = 5.2;
const LINK = 4.6;

const parse = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const format = (rgb: Rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
/** `amount` de `a` sobre `b`. */
const mix = (a: string, b: string, amount: number) => {
  const other = parse(b);
  return format(parse(a).map((v, i) => v * amount + other[i]! * (1 - amount)) as Rgb);
};

function luminance(hex: string): number {
  const [r, g, b] = parse(hex).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const darkenUntil = (color: string, background: string, ratio: number) => {
  let result = color;
  while (contrast(result, background) < ratio) result = mix(result, '#000000', 0.96);
  return result;
};

export const isColor = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/.test(value);

/** Variables de `index.css` para un color. Null si no hay uno válido: queda la paleta de MiClub. */
export function clubTheme(color: string | null | undefined): Record<string, string> | null {
  if (!isColor(color)) return null;
  const dark = contrast(color, INK) < ON_COLOR;
  const surface = dark ? darkenUntil(color, WHITE, ON_COLOR) : color;
  const on = dark ? WHITE : INK;
  const page = mix(color, '#f6f6f6', 0.03);
  // Un amarillo oscurecido es marrón: con colores muy claros, los links van en tinta.
  const veryLight = luminance(color) > 0.5;
  const action = veryLight ? INK : darkenUntil(color, page, LINK);
  const hover = !dark ? mix(surface, WHITE, 0.75) : luminance(surface) < 0.03 ? mix(surface, WHITE, 0.82) : mix(surface, '#000000', 0.82);
  return {
    '--cancha': surface,
    '--sobre': on,
    '--boton': surface,
    '--boton-oscuro': hover,
    '--boton-borde': veryLight ? INK : 'transparent',
    '--accion': action,
    '--banderin': mix(surface, on, 0.35),
    '--tinte': mix(color, WHITE, 0.12),
    '--cal': page,
    '--suave': '#e6e7e8',
    '--tinta': INK,
    '--gris': '#54575b',
    '--linea': '#dcdddf',
    '--borde': '#7b7f84',
  };
}
