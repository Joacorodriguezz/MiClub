/**
 * Alta a mitad de mes (doc 02, «Alta a mitad de mes»). Función pura: fechas `YYYY-MM-DD` ya en hora de Argentina
 * (son columnas `DATE`), montos en centavos.
 *
 * Solo cambia el mes del alta. El día 1 es el mes completo en las tres reglas. La baja no se prorratea.
 *
 * REDONDEO (regla escrita): proporcional = precio base × días / días del mes, incluido el día del alta, al centavo
 * con las mitades hacia arriba: `floor((2 × precio × días + díasDelMes) / (2 × díasDelMes))`. El resultado es el
 * precio base del cargo; los descuentos se calculan después, sobre él.
 */
import { monthBounds } from './billing-months';

export type JoinProration = 'FULL_MONTH' | 'PRORATED' | 'NEXT_MONTH';

export interface ProrationDetail {
  /** Días que se cobran, contando el del alta. */
  days: number;
  monthDays: number;
  /** Precio del mes completo. */
  fullCents: bigint;
}

export type JoinCharge =
  /** El alta es posterior al mes, o la regla es «desde el mes siguiente»: no se cobra este mes. */
  | { deferred: true }
  | { deferred: false; cents: bigint; proration: ProrationDetail | null };

export function chargeForJoin(
  rule: JoinProration,
  priceCents: bigint,
  startedOn: string,
  year: number,
  month: number,
): JoinCharge {
  const { first, last } = monthBounds(year, month);
  if (rule === 'FULL_MONTH' || startedOn <= first) return { deferred: false, cents: priceCents, proration: null };
  if (rule === 'NEXT_MONTH' || startedOn > last) return { deferred: true };
  const monthDays = Number(last.slice(8));
  const days = monthDays - Number(startedOn.slice(8)) + 1;
  const cents = (2n * priceCents * BigInt(days) + BigInt(monthDays)) / (2n * BigInt(monthDays));
  return { deferred: false, cents, proration: { days, monthDays, fullCents: priceCents } };
}

export const prorationLabel = (p: ProrationDetail) => `${p.days} de ${p.monthDays} días`;
