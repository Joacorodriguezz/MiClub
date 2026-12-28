/**
 * Dos cuentas pueden llamarse igual, y registrar una transferencia en la equivocada le acredita la plata a otra
 * familia. Cuando el nombre se repite en el club se agrega lo que la distingue. Teléfono y DNI llegan de la API solo
 * para quien puede ver el padrón.
 */
export interface Identity { sharedName?: boolean; phone: string | null; dniEnding: string | null }

export const dniEndingOf = (people: readonly { dni: string | null }[]) => people.find((p) => p.dni)?.dni?.slice(-3) ?? null;

/** Texto que distingue a la cuenta, o vacío si nadie más se llama igual. */
export function whoIs({ sharedName, phone, dniEnding }: Identity): string {
  if (!sharedName) return '';
  const known = [phone && `Tel. ${phone}`, dniEnding && `DNI terminado en ${dniEnding}`].filter(Boolean);
  return known.length > 0 ? known.join(', ') : 'Hay otra cuenta con este nombre. Confirmá cuál es antes de registrar';
}
