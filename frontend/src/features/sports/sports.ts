import { monthName, parsePesos, pesos, plural } from '../../shared/utils/format.ts';

/* Formas de la API de disciplinas y textos para quien arma el club. Los importes son centavos. */
export interface League { id: string; name: string }
export interface Discipline { id: string; name: string; activeEnrollments: number; leagues: League[] }
export interface Season { id: string; year: number; startsOn: string; endsOn: string }
export interface AgeCategory { id: string; name: string; birthYearFrom: number; birthYearTo: number }
export interface AgeTable { status: 'EMPTY' | 'DRAFT' | 'CONFIRMED'; categories: AgeCategory[] }
export interface SeasonWarnings {
  withoutCategory: { total: number; items: { enrollmentId: string; name: string; birthYear: number | null }[] };
  manualExceptions: { total: number; items: { enrollmentId: string; name: string; categoryName: string; reason: string; fromSeasonYear: number; copyable: boolean }[] };
}
export interface DisciplinePrice {
  categoryId: string; categoryName: string; currentPriceCents: number | null; currentMonths: number[] | null;
  prices: { id: string; amountCents: number; validFrom: string; months: number[] }[];
}
export interface Enrollment {
  id: string; disciplineId: string; disciplineName: string; leagueId: string; leagueName: string; startedOn: string; endedOn: string | null;
  category: { name: string; isException: boolean } | null; exceptionReason: string | null;
}
export interface DiscountValue { valueType: 'PERCENT' | 'FIXED'; percentBp: number | null; fixedCents: number | null }
export interface DiscountRule extends DiscountValue { id: string; kind: 'MULTI_DISCIPLINE' | 'SIBLING'; siblingScope: 'FAMILY' | 'SAME_DISCIPLINE' | null; active: boolean }
export interface Scholarship extends DiscountValue {
  id: string; personId: string; personName: string; disciplineId: string | null; disciplineName: string | null;
  validFrom: string; validTo: string | null; reason: string;
}
export interface Discounts { stackDiscounts: boolean; rules: DiscountRule[]; scholarships: Scholarship[] }

/** «a, b y c» */
export const listed = (words: string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} y ${words.at(-1)}`);

/** En qué meses se cobra: «todo el año», «de marzo a diciembre» o los meses sueltos. */
export function monthsText(months: number[] | null): string {
  const list = [...new Set(months ?? [])].sort((a, b) => a - b);
  if (list.length === 0 || list.length === 12) return 'todo el año';
  if (list.length > 2 && list.at(-1)! - list[0]! === list.length - 1) return `de ${monthName(list[0]!)} a ${monthName(list.at(-1)!)}`;
  return `solo ${listed(list.map(monthName))}`;
}

export const yearsText = (c: { birthYearFrom: number; birthYearTo: number }) =>
  c.birthYearFrom === c.birthYearTo ? `Nacidos en ${c.birthYearFrom}` : `Nacidos de ${c.birthYearFrom} a ${c.birthYearTo}`;

type Years = Pick<AgeCategory, 'birthYearFrom' | 'birthYearTo'>;

/** Años para la próxima categoría: los que siguen hacia atrás, de a tantos como la última que se cargó. */
export function nextYears(rows: readonly Years[], seasonYear: number): Years {
  const oldest = rows.reduce<Years | null>((min, r) => (!min || r.birthYearFrom < min.birthYearFrom ? r : min), null);
  if (!oldest) return { birthYearFrom: seasonYear - 6, birthYearTo: seasonYear - 6 };
  const width = Math.min(oldest.birthYearTo - oldest.birthYearFrom, 9);
  return { birthYearFrom: oldest.birthYearFrom - 1 - width, birthYearTo: oldest.birthYearFrom - 1 };
}

/** Años de nacimiento que quedaron en el medio sin categoría. */
export function missingYears(rows: readonly Years[]): number[] {
  if (rows.length === 0) return [];
  const from = Math.min(...rows.map((r) => r.birthYearFrom));
  const to = Math.max(...rows.map((r) => r.birthYearTo));
  return Array.from({ length: to - from + 1 }, (_, i) => from + i).filter((y) => !rows.some((r) => r.birthYearFrom <= y && y <= r.birthYearTo));
}

/** Temporada que se muestra primero: la que está en curso; si no, la última que empezó; si no, la más cercana. */
export function currentSeason(seasons: readonly Season[], today: string): Season | null {
  const byStart = [...seasons].sort((a, b) => a.startsOn.localeCompare(b.startsOn));
  return byStart.find((s) => s.startsOn <= today && today <= s.endsOn) ?? [...byStart].reverse().find((s) => s.startsOn <= today) ?? byStart[0] ?? null;
}

/** «12,5» → 1250 puntos básicos. Null si no es un porcentaje entre 0,01 y 100. */
export function parsePercent(input: string): number | null {
  const match = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(input.replace(/[\s%]/g, ''));
  if (!match) return null;
  const bp = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return bp >= 1 && bp <= 10000 ? bp : null;
}
export const percentText = (bp: number) => String(bp / 100).replace('.', ',');

export const discountText = (d: DiscountValue) =>
  d.valueType === 'FIXED' ? `${pesos(d.fixedCents ?? 0)} menos` : d.percentBp === 10000 ? 'no paga' : `${percentText(d.percentBp ?? 0)} % menos`;

/** «no paga Fútbol», «25 % menos en todo» */
export function scholarshipText(s: DiscountValue & { disciplineName: string | null }): string {
  if (s.valueType === 'PERCENT' && s.percentBp === 10000) return s.disciplineName ? `no paga ${s.disciplineName}` : 'no paga nada';
  return `${discountText(s)} en ${s.disciplineName ?? 'todo'}`;
}

/** Lo escrito en el formulario, como lo espera la API. Null si no se entiende. */
export function readDiscount(type: DiscountValue['valueType'], value: string): DiscountValue | null {
  if (type === 'PERCENT') {
    const percentBp = parsePercent(value);
    return percentBp === null ? null : { valueType: type, percentBp, fixedCents: null };
  }
  const fixedCents = parsePesos(value);
  return fixedCents ? { valueType: type, percentBp: null, fixedCents } : null;
}

/** «214 inscriptos en 2 ligas» */
export function disciplineSummary(d: Discipline): string {
  const people = d.activeEnrollments === 0 ? 'Nadie inscripto' : plural(d.activeEnrollments, 'inscripto', 'inscriptos');
  return d.leagues.length === 0 ? `${people}. Falta la liga` : `${people}, ${d.leagues.length === 1 ? d.leagues[0]!.name : `${d.leagues.length} ligas`}`;
}
