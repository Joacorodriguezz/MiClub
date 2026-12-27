/**
 * De uno o dos colores del club sale toda la paleta. El club elige cualquiera: el texto que va encima, el de los
 * links y el de los botones se calculan para que siempre se puedan leer (AA). El segundo color es opcional; sin él
 * se deriva del principal.
 */
type Rgb = [number, number, number];

const WHITE = '#ffffff';
const BLACK = '#000000';
/** AA para texto normal. */
const READABLE = 4.5;

const parse = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
/** De `a` hacia `b`: 0 es `a`, 1 es `b`. */
const mix = (a: string, b: string, amount: number) => {
  const other = parse(b);
  return `#${parse(a).map((v, i) => Math.round(v * (1 - amount) + other[i]! * amount).toString(16).padStart(2, '0')).join('')}`;
};

function luminance(hex: string): number {
  const [r, g, b] = parse(hex).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function darkenUntil(color: string, ratio: number): string {
  for (let amount = 0; ; amount += 0.02) {
    const result = mix(color, BLACK, Math.min(amount, 1));
    if (contrast(result, WHITE) >= ratio) return result;
  }
}

export const isColor = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/.test(value);

/** Variables de `index.css`. Null si el color no es válido: queda la paleta de MiClub. */
export function clubTheme(color: string | null | undefined, secondary?: string | null): Record<string, string> | null {
  if (!isColor(color)) return null;
  const second = isColor(secondary) ? secondary : null;
  // Con un color claro (amarillo, celeste, blanco) los bordes y los links van en tinta: aclarado no se vería.
  const light = contrast(color, WHITE) < 3;
  const ink = mix('#101216', color, light ? 0.03 : 0.14);
  const strong = light ? ink : darkenUntil(color, 5.5);
  const on = contrast(color, WHITE) >= READABLE ? WHITE : contrast(color, ink) >= READABLE ? ink : BLACK;
  // El segundo color llega a los botones solo si el texto blanco se lee encima y se distingue del principal.
  const action = second && contrast(second, WHITE) >= READABLE && contrast(second, color) >= 1.2 ? second : strong;
  return {
    '--club': color,
    '--sobre-club': on,
    '--segundo': second ?? (light ? ink : mix(color, BLACK, 0.5)),
    '--tinta': ink,
    '--fuerte': strong,
    '--accion': action,
    '--borde': light ? ink : color,
    '--suelo': luminance(color) > 0.9 ? '#eef0f2' : mix(WHITE, color, light ? 0.2 : 0.08),
    '--linea': mix(WHITE, ink, 0.16),
    '--gris': mix(ink, WHITE, 0.24),
  };
}
