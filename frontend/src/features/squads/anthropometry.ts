import { parseMeasure } from './measurements.ts';

/** Una toma antropométrica. Los valores viajan en décimas de milímetro. */
export interface Session { id: string; measuredOn: string; takenBy: string | null; values: Record<string, number | null> }
export interface PlayerAnthropometry { firstName: string; lastName: string; sessions: Session[] }

/** `min` y `max` en décimas de milímetro: los mismos que revisa el servidor. */
export interface Site { key: string; name: string; min: number; max: number }
/** `scale`: cuántas décimas de milímetro tiene la unidad en la que se escribe. */
export interface SiteGroup { title: string; unit: 'mm' | 'cm'; scale: number; sites: Site[] }

const group = (title: string, unit: 'mm' | 'cm', min: number, max: number, names: Record<string, string>): SiteGroup =>
  ({ title, unit, scale: unit === 'mm' ? 10 : 100, sites: Object.entries(names).map(([key, name]) => ({ key, name, min, max })) });

export const SITE_GROUPS: readonly SiteGroup[] = [
  group('Pliegues', 'mm', 10, 1000, {
    tricepsFold: 'Tríceps', subscapularFold: 'Subescapular', bicepsFold: 'Bíceps', iliacCrestFold: 'Cresta ilíaca',
    supraspinaleFold: 'Supraespinal', abdominalFold: 'Abdominal', thighFold: 'Muslo', calfFold: 'Pantorrilla',
  }),
  group('Perímetros', 'cm', 500, 20000, {
    relaxedArmGirth: 'Brazo relajado', flexedArmGirth: 'Brazo flexionado', waistGirth: 'Cintura',
    hipGirth: 'Cadera', thighGirth: 'Muslo', calfGirth: 'Pantorrilla',
  }),
  group('Diámetros', 'cm', 200, 2000, { humerusBreadth: 'Húmero', wristBreadth: 'Muñeca', femurBreadth: 'Fémur' }),
  {
    title: 'Longitudes', unit: 'cm', scale: 100,
    sites: [{ key: 'sittingHeight', name: 'Talla sentado', min: 3000, max: 15000 }, { key: 'armSpan', name: 'Envergadura', min: 5000, max: 25000 }],
  },
];

export const siteText = (value: number | null | undefined, { scale }: Pick<SiteGroup, 'scale'>): string =>
  value === null || value === undefined ? '' : (value / scale).toLocaleString('es-AR', { maximumFractionDigits: 2 });

/** Lo escrito en el formulario, listo para mandar, o qué hay que revisar. Las medidas vacías no se mandan. */
export function readSession(read: (key: string) => string): { values: Record<string, number> } | { error: string } {
  const values: Record<string, number> = {};
  for (const g of SITE_GROUPS) {
    for (const s of g.sites) {
      const value = parseMeasure(read(s.key), g.scale);
      if (value === null) continue;
      if (Number.isNaN(value) || value < s.min || value > s.max) {
        return { error: `Revisá ${s.name.toLowerCase()}, en ${g.title.toLowerCase()}: va en ${g.unit === 'mm' ? 'milímetros' : 'centímetros'}, entre ${siteText(s.min, g)} y ${siteText(s.max, g)}.` };
      }
      values[s.key] = value;
    }
  }
  return Object.keys(values).length === 0 ? { error: 'Completá al menos una medida.' } : { values };
}

/** Las medidas que tienen algún dato, por grupo, para comparar las tomas. */
export const measuredGroups = (sessions: readonly Session[]): SiteGroup[] =>
  SITE_GROUPS.map((g) => ({ ...g, sites: g.sites.filter((s) => sessions.some((x) => (x.values[s.key] ?? null) !== null)) })).filter((g) => g.sites.length > 0);
