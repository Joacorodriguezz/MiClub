/** Minúsculas, sin acentos ni signos: para comparar nombres y descripciones. */
export function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Valores que se cargan para salir del paso y no son el documento de nadie. */
const FILLER_DNIS = new Set(['123456', '1234567', '12345678', '123456789', '87654321']);

/**
 * Documento normalizado (sin puntos, espacios, guiones ni ceros a la izquierda), o null si no parece uno.
 * Acepta el DNI argentino, incluidos los de extranjeros (6 a 9 dígitos), y el documento o pasaporte
 * extranjero con hasta tres letras adelante (`AAB123456`). Rechaza lo claramente inválido: todos los
 * dígitos iguales y los rellenos como 12345678.
 */
export function normalizeDni(value: string | null | undefined): string | null {
  const compact = (value ?? '').replace(/[.\s-]/g, '').toUpperCase().replace(/^DNI:?/, '');
  if (/^\d+$/.test(compact)) {
    const digits = compact.replace(/^0+/, '');
    const valid = digits.length >= 6 && digits.length <= 9 && !/^(\d)\1+$/.test(digits) && !FILLER_DNIS.has(digits);
    return valid ? digits : null;
  }
  return /^[A-Z]{1,3}\d{5,9}$/.test(compact) ? compact : null;
}

/**
 * Teléfono argentino en el formato que pide wa.me: 549 + área + número.
 * Null si no alcanzan los dígitos: es mejor no armar el link que mandarlo a otro.
 */
export function whatsappNumber(phone: string | null | undefined): string | null {
  let digits = (phone ?? '').replace(/\D/g, '').replace(/^00/, '');
  if (digits.startsWith('54')) digits = digits.slice(2);
  digits = digits.replace(/^0/, '');
  if (digits.length === 11 && digits.startsWith('9')) digits = digits.slice(1);
  if (digits.length === 12) {
    // Forma local con 15: área (2 a 4 dígitos) + 15 + número.
    for (const area of [2, 3, 4]) {
      if (digits.slice(area, area + 2) === '15') {
        digits = digits.slice(0, area) + digits.slice(area + 2);
        break;
      }
    }
  }
  return digits.length === 10 ? `549${digits}` : null;
}

/** "Pérez, Ana" → celda CSV. Neutraliza fórmulas: Excel ejecuta lo que empieza con = + - @. */
export function csvCell(value: string | number | null | undefined): string {
  let cell = value === null || value === undefined ? '' : String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(cell)) cell = `'${cell}`;
  return /[";\n\r]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

/** CSV con `;` y BOM: es lo que abre bien el Excel en español. */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(';')).join('\r\n')}\r\n`;
}
