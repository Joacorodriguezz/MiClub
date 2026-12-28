import { day, pesos } from '../../shared/utils/format.ts';

/** Reglas de cobro del club, como las devuelve la API. */
export type LateFeeType = 'FIXED' | 'PERCENT';
export type JoinRule = 'FULL_MONTH' | 'PRORATED' | 'NEXT_MONTH';
export interface CollectionRules {
  lateFee: { enabled: boolean; type: LateFeeType | null; fixedCents: number | null; percentBp: number | null; daysAfterDue: number | null; enabledOn: string | null };
  joinProration: JoinRule;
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
  return `Una cuota de ${pesos(cents)} que vence el ${day(dueDate)} y sigue sin pagarse el ${day(addDays(dueDate, days))} suma ${pesos(late)} de recargo. La familia pasa a deber ${pesos(cents + late)}.`;
}

/** Cuánto paga el mes del alta quien entra el 16 de un mes de 30 días. */
export function joinExample(rule: JoinRule, cents: number): string {
  if (rule === 'FULL_MONTH') return `Paga ${pesos(cents)}, el mes entero.`;
  if (rule === 'NEXT_MONTH') return 'Ese mes no paga. Empieza con la cuota siguiente.';
  return `Paga ${pesos(Math.floor((2 * cents * 15 + 30) / 60))}, por 15 de los 30 días.`;
}
