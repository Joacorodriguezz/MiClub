/**
 * Qué se cobra en un mes y qué inscripciones cuentan. Funciones puras (fechas `YYYY-MM-DD`).
 */

export const ALL_MONTHS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

/** Primer y último día de un mes, `YYYY-MM-DD`. */
export function monthBounds(year: number, month: number): { first: string; last: string } {
  const pad = (n: number) => String(n).padStart(2, '0');
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { first: `${year}-${pad(month)}-01`, last: `${year}-${pad(month)}-${pad(lastDay)}` };
}

/** Un cargo se cobra en `month` si está en su lista de meses. Sin lista (`null`), todo el año. */
export function billsInMonth(months: readonly number[] | null | undefined, month: number): boolean {
  return !months || months.length === 0 || months.includes(month);
}

/**
 * Una inscripción se cobra en un mes si estuvo vigente algún día de ese mes: se dio de alta
 * hasta el último día y no se dio de baja antes del primero. No hay prorrateo (doc 02, regla
 * abierta): el mes del alta y el de la baja se cobran completos.
 */
export function isEnrolledIn(
  enrollment: { startedOn: string; endedOn: string | null },
  year: number,
  month: number,
): boolean {
  const { first, last } = monthBounds(year, month);
  return enrollment.startedOn <= last && (enrollment.endedOn === null || enrollment.endedOn >= first);
}
