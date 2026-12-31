import { day, pesos, plural } from '../../shared/utils/format.ts';

/** Reglas de cobro del club, como las devuelve la API. */
export type LateFeeType = 'FIXED' | 'PERCENT';
export type JoinRule = 'FULL_MONTH' | 'PRORATED' | 'NEXT_MONTH';
export interface CollectionRules {
  lateFee: { enabled: boolean; type: LateFeeType | null; fixedCents: number | null; percentBp: number | null; daysAfterDue: number | null; enabledOn: string | null };
  joinProration: JoinRule;
  /** Quien adelanta una cuota no paga la diferencia si sube. */
  freezeAdvancePrice: boolean;
  /** Las cuotas salen solas desde ese día de cada mes. */
  autoIssue: { enabled: boolean; day: number };
  transfersEnabled: boolean;
  /** Adelantos que esperan su cuota: conservan la regla con la que se pagaron. */
  pendingAdvances: { keepPrice: number; payDifference: number };
}

/** Recargo de una cuota a la que le faltan `cents`. La misma cuenta que hace la API: al centavo, mitades hacia arriba. */
export const lateFeeOn = (cents: number, fee: { fixedCents: number | null; percentBp: number | null }): number =>
  fee.fixedCents ?? Math.floor((2 * cents * (fee.percentBp ?? 0) + 10_000) / 20_000);

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** El recargo sobre una cuota real del club, en pesos y con fechas. */
export function lateFeeExample(cents: number, dueDate: string, days: number, fee: { fixedCents: number | null; percentBp: number | null }): string {
  const late = lateFeeOn(cents, fee);
  return `Una cuota de ${pesos(cents)} que vence el ${day(dueDate)} y sigue sin pagarse el ${day(addDays(dueDate, days))} suma ${pesos(late)} de recargo. El socio pasa a deber ${pesos(cents + late)}.`;
}

/** Qué pasa si la cuota adelantada sube un 10 %. */
export function freezeExample(freeze: boolean, cents: number): string {
  const up = Math.round(cents / 10);
  return `Un socio adelanta una cuota de ${pesos(cents)} y después sube a ${pesos(cents + up)}. ${freeze ? `No paga nada más: el club bonifica los ${pesos(up)}.` : `Cuando llega ese mes, paga los ${pesos(up)} que faltan.`}`;
}

/** Cambiar la regla no toca lo ya adelantado. Sin adelantos a la espera, no hay nada que avisar. */
export function advancesKept({ keepPrice, payDifference }: CollectionRules['pendingAdvances']): string {
  const total = keepPrice + payDifference;
  if (total === 0) return '';
  const say = (n: number, one: string, many: string) => n > 0 && `${n} ${n === 1 ? one : many}`;
  const parts = [say(keepPrice, 'conserva el precio', 'conservan el precio'), say(payDifference, 'paga la diferencia', 'pagan la diferencia')].filter(Boolean).join(' y ');
  return `Cambiar esto no modifica lo ya adelantado. Hoy hay ${plural(total, 'cuota adelantada', 'cuotas adelantadas')}: ${parts}.`;
}

/** Cuánto paga el mes del alta quien entra el 16 de un mes de 30 días. */
export function joinExample(rule: JoinRule, cents: number): string {
  if (rule === 'FULL_MONTH') return `Paga ${pesos(cents)}, el mes entero.`;
  if (rule === 'NEXT_MONTH') return 'Ese mes no paga. Empieza con la cuota siguiente.';
  return `Paga ${pesos(Math.floor((2 * cents * 15 + 30) / 60))}, por 15 de los 30 días.`;
}
