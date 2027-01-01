export interface LatestMeasurement { id: string; firstName: string; lastName: string; heightMm: number | null; heightOn: string | null; weightG: number | null; weightOn: string | null }
export interface Measurement { id: string; measuredOn: string; heightMm: number | null; weightG: number | null; takenBy: string | null }

const number = (value: number) => value.toLocaleString('es-AR', { maximumFractionDigits: 1 });
export const heightText = (mm: number | null) => (mm === null ? '' : `${number(mm / 10)} cm`);
export const weightText = (g: number | null) => (g === null ? '' : `${number(g / 1000)} kg`);

/** Lo último de cada dato. Si son de días distintos, cada uno lleva su fecha. */
export function latestText(p: LatestMeasurement, day: (date: string) => string): string {
  const values = [{ text: heightText(p.heightMm), on: p.heightOn }, { text: weightText(p.weightG), on: p.weightOn }].filter((v) => v.on !== null);
  if (values.length === 0) return 'Sin mediciones';
  const together = values.every((v) => v.on === values[0]!.on);
  return `Última: ${together ? `${values.map((v) => v.text).join(', ')}, el ${day(values[0]!.on!)}` : values.map((v) => `${v.text} el ${day(v.on!)}`).join(', ')}`;
}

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
