/**
 * Recargo por mora: las dos cuentas del cálculo, sin base de datos (doc 02, «Recargo por mora»).
 */
import { percentOf } from './discounts';

export type LateFeeValue =
  | { type: 'FIXED'; fixedCents: bigint }
  | { type: 'PERCENT'; percentBp: number };

/**
 * Cuánto recargo corresponde a una cuota a la que le faltan `outstandingCents`. Cero si no falta nada o el porcentaje
 * redondea a cero (al centavo, mitades hacia arriba). Un monto fijo se cobra entero, aunque falte menos que eso.
 */
export function lateFeeCents(outstandingCents: bigint, value: LateFeeValue): bigint {
  if (outstandingCents <= 0n) return 0n;
  return value.type === 'FIXED' ? value.fixedCents : percentOf(outstandingCents, value.percentBp);
}

const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/**
 * Día en que le corresponde el recargo a una cuota: `daysAfterDue` días después de su vencimiento. Si la cuota se
 * emitió después de vencida, los días se cuentan desde la emisión: nadie recibe un recargo sobre una cuota que
 * todavía no conocía. Es también el vencimiento del cargo de recargo, así no depende de cuándo corre el job.
 */
export function lateFeeDate(dueDate: string, issuedOn: string, daysAfterDue: number): string {
  return addDays(dueDate > issuedOn ? dueDate : issuedOn, daysAfterDue);
}
