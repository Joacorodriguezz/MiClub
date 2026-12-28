/**
 * Categoría deportiva: se DERIVA, nunca se guarda (doc 02).
 *
 * Funciones puras, sin acceso a la base. La tabla de equivalencias dice, para una liga y
 * una temporada, qué años de nacimiento cubre cada nombre de categoría.
 */

export interface EquivalenceRow {
  id: string;
  name: string;
  /** Año de nacimiento, inclusive. */
  birthYearFrom: number;
  /** Año de nacimiento, inclusive. Igual a `birthYearFrom` cuando es una sola clase ("la 2012"). */
  birthYearTo: number;
}

/** Año de una fecha `YYYY-MM-DD`. */
export const birthYearOf = (birthDate: string): number => Number(birthDate.slice(0, 4));

/**
 * Categoría de un socio según una tabla de equivalencias confirmada. Si el club cargó una
 * excepción manual (`exception`, una fila de la misma tabla), gana sobre la derivada.
 * Devuelve `null` si ninguna fila cubre el año de nacimiento.
 */
export function deriveCategory(
  birthYear: number,
  rows: readonly EquivalenceRow[],
  exception?: EquivalenceRow | null,
): { name: string; equivalenceId: string; isException: boolean } | null {
  if (exception) return { name: exception.name, equivalenceId: exception.id, isException: true };
  const row = rows.find((r) => birthYear >= r.birthYearFrom && birthYear <= r.birthYearTo);
  return row ? { name: row.name, equivalenceId: row.id, isException: false } : null;
}

/** Dos filas se pisan si comparten algún año de nacimiento. Devuelve el primer par que se pisa. */
export function findOverlap<T extends { name: string; birthYearFrom: number; birthYearTo: number }>(
  rows: readonly T[],
): [T, T] | null {
  const sorted = [...rows].sort((a, b) => a.birthYearFrom - b.birthYearFrom || a.birthYearTo - b.birthYearTo);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i]!.birthYearFrom <= sorted[i - 1]!.birthYearTo) return [sorted[i - 1]!, sorted[i]!];
  }
  return null;
}

/**
 * Cambio de temporada: la tabla anterior corrida `years` años (normalmente 1). Quien era
 * "la 2012" pasa a "la 2013": la categoría se llama igual y cubre a los nacidos un año después.
 */
export function shiftEquivalences<T extends { name: string; birthYearFrom: number; birthYearTo: number }>(
  rows: readonly T[],
  years: number,
): { name: string; birthYearFrom: number; birthYearTo: number }[] {
  return rows.map((r) => ({
    name: r.name,
    birthYearFrom: r.birthYearFrom + years,
    birthYearTo: r.birthYearTo + years,
  }));
}

/** Temporada por defecto de un año: de marzo a diciembre. Configurable por club. */
export function defaultSeasonDates(year: number): { startsOn: string; endsOn: string } {
  return { startsOn: `${year}-03-01`, endsOn: `${year}-12-31` };
}
