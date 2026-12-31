/**
 * El club elige cualquier color: lo que va encima, el papel, los grises y los bordes se calculan para que siempre se
 * puedan leer (AA). El segundo color es opcional; sin él se deriva del principal.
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

/** El mismo color, tan oscuro como haga falta para contrastar con todos los fondos. */
function darkenUntil(color: string, ratio: number, backgrounds: string[]): string {
  for (let amount = 0; ; amount += 0.02) {
    const result = mix(color, BLACK, Math.min(amount, 1));
    if (amount >= 1 || backgrounds.every((b) => contrast(result, b) >= ratio)) return result;
  }
}

export const isColor = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/.test(value);

/** Los colores de MiClub, para lo que todavía no es de un club: el ingreso y las invitaciones. Se cambian solo acá (y en `public/favicon.svg`, que lo controla un test). */
export const MICLUB = { color: '#17573b', secondaryColor: '#f2c230' };

/** Variables de `index.css`. Null si el color no es válido: queda la paleta neutra. */
export function clubTheme(color: string | null | undefined, secondary?: string | null): Record<string, string> | null {
  if (!isColor(color)) return null;
  const [r, g, b] = parse(color);
  const white = Math.min(r, g, b) >= 225;
  // Rosado parecería una alerta: con un club rojo el papel y los renglones son de un gris cálido.
  const red = r > 90 && r - Math.max(g, b) > 60 && Math.abs(g - b) < 45;
  // Con un color claro (amarillo, celeste, blanco) los links van en tinta: oscurecido ya no sería el del club.
  const light = contrast(color, WHITE) < 3;
  const ink = mix('#101216', color, light ? 0.03 : 0.14);
  const on = contrast(color, WHITE) >= READABLE ? WHITE : contrast(color, ink) >= READABLE ? ink : BLACK;

  // El papel es casi blanco, con apenas un tinte: el color fuerte va en el encabezado, el menú y el escudo.
  const tint = white ? '#8d9096' : red ? '#8f857d' : color;
  const paper = mix(WHITE, tint, light || red ? 0.055 : 0.035);
  const floor = mix(WHITE, tint, light ? 0.13 : red ? 0.12 : 0.085);
  const surfaces = [WHITE, paper, floor];
  const strong = light ? ink : darkenUntil(color, 5, surfaces);
  const rule = red ? '#5d554f' : strong;
  const second = isColor(secondary) ? secondary : light ? ink : mix(color, BLACK, 0.5);
  return {
    // Encabezado, menú, escudo y tapa del carnet, con lo que va encima.
    '--club': color,
    '--sobre-club': on,
    // La franja que los remata. Si los dos colores casi no se distinguen, va el del texto.
    '--segundo': contrast(second, color) >= 1.35 ? second : on,
    // Links, sello de pagado y filetes sobre papel.
    '--fuerte': strong,
    // Botón principal. El de un club blanco va en tinta: en blanco parecería secundario.
    '--boton': white ? ink : color,
    '--sobre-boton': white ? WHITE : on,
    '--filo': light ? ink : color,
    // Papel, lo elegido y los avisos, renglones, texto secundario y bordes de lo que se completa.
    '--papel': paper,
    '--suelo': floor,
    '--linea': mix(paper, rule, 0.2),
    '--linea-fuerte': mix(paper, rule, 0.4),
    '--gris': darkenUntil('#5a6270', 4.6, surfaces),
    '--control': darkenUntil('#868e9a', 3.05, surfaces),
  };
}
