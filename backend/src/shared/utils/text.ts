/** Minúsculas, sin acentos ni signos: para comparar nombres y descripciones. */
export function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** DNI solo con dígitos, o null si no parece uno. */
export function normalizeDni(value: string | null | undefined): string | null {
  const digits = (value ?? '').replace(/[.\s-]/g, '');
  return /^\d{6,9}$/.test(digits) ? digits : null;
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
