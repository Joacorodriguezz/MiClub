export interface LatestMeasurement { id: string; firstName: string; lastName: string; measuredOn: string | null; heightMm: number | null; weightG: number | null }
export interface Measurement { id: string; measuredOn: string; heightMm: number | null; weightG: number | null; takenBy: string | null }

const number = (value: number) => value.toLocaleString('es-AR', { maximumFractionDigits: 1 });
export const heightText = (mm: number | null) => (mm === null ? '' : `${number(mm / 10)} cm`);
export const weightText = (g: number | null) => (g === null ? '' : `${number(g / 1000)} kg`);

/** «152,5» con una unidad de `scale`: centímetros a milímetros (10) o kilos a gramos (1000). Vacío es null; lo que no es un número, NaN. */
export function parseMeasure(text: string, scale: number): number | null {
  const clean = text.trim().replace(',', '.');
  if (clean === '') return null;
  return /^\d+(\.\d+)?$/.test(clean) ? Math.round(Number(clean) * scale) : NaN;
}

/** Quien escribe 1,52 quiso decir metros. */
export const parseHeight = (text: string): number | null => {
  const mm = parseMeasure(text, 10);
  return mm !== null && mm > 0 && mm < 30 ? parseMeasure(text, 1000) : mm;
};
