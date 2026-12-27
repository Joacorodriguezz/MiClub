/**
 * El club elige cualquier color: el texto que va encima, el de los links y el del botón principal se calculan para que
 * siempre se puedan leer (AA). El segundo color es opcional y solo se usa en el carnet; sin él se deriva del principal.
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
  // Con un color claro (amarillo, celeste, blanco) los links y el botón van en tinta: oscurecido ya no sería el del club.
  const light = contrast(color, WHITE) < 3;
  const ink = mix('#101216', color, light ? 0.03 : 0.14);
  const strong = light ? ink : darkenUntil(color, 5.5);
  const on = contrast(color, WHITE) >= READABLE ? WHITE : contrast(color, ink) >= READABLE ? ink : BLACK;
  return {
    // Fondo y texto del carnet, con el segundo color al pie.
    '--club': color,
    '--sobre-club': on,
    '--segundo': isColor(secondary) ? secondary : light ? ink : mix(color, BLACK, 0.5),
    // Links, botón principal e ítem activo del menú, con su fondo.
    '--fuerte': strong,
    '--tenue': luminance(color) > 0.9 ? '#eeeeef' : mix(WHITE, color, light ? 0.18 : 0.08),
  };
}
