import readExcel from 'read-excel-file/node';
import { badRequest } from '../../shared/errors/http-error';

export interface Sheet {
  name: string;
  rows: string[][];
}

export const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_ROWS = 5_000;
const MAX_COLUMNS = 60;
const MAX_CELL = 300;
const MAX_UNZIPPED_BYTES = 60 * 1024 * 1024;

/** Lector de CSV con comillas. El separador es el que más aparece fuera de comillas. */
export function parseCsv(content: string): string[][] {
  const text = content.replace(/^\uFEFF/, '');
  const head = text.split(/\r?\n/, 10).join('\n').replace(/"[^"]*"/g, '');
  const separator = [';', ',', '\t', '|']
    .map((s) => ({ s, count: head.split(s).length }))
    .sort((a, b) => b.count - a.count)[0]!.s;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endRow = () => {
    row.push(cell);
    rows.push(row);
    row = [];
    cell = '';
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === separator) {
      row.push(cell);
      cell = '';
    } else if (char === '\n') endRow();
    else if (char !== '\r') cell += char;
  }
  if (cell !== '' || row.length > 0) endRow();
  return rows;
}

/** Suma lo que declara ocupar el .xlsx descomprimido, para no abrir un archivo bomba. */
function unzippedSize(file: Buffer): number {
  let total = 0;
  let at = file.indexOf(Buffer.from('PK\x01\x02', 'latin1'));
  while (at !== -1 && at + 46 <= file.length && file.readUInt32LE(at) === 0x02014b50) {
    total += file.readUInt32LE(at + 24);
    at += 46 + file.readUInt16LE(at + 28) + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32);
  }
  return total;
}

const cellText = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  // Excel guarda las fechas sin zona: el lector las devuelve en UTC.
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10);
  return String(value).replace(/\s+/g, ' ').trim().slice(0, MAX_CELL);
};

export async function readSpreadsheet(file: Buffer): Promise<Sheet[]> {
  let sheets: { name: string; rows: unknown[][] }[];
  if (file.subarray(0, 2).toString('latin1') === 'PK') {
    if (unzippedSize(file) > MAX_UNZIPPED_BYTES) throw badRequest('El archivo es demasiado grande');
    try {
      sheets = (await readExcel(file)).map((s) => ({ name: s.sheet, rows: s.data as unknown[][] }));
    } catch {
      throw badRequest('No se pudo leer el Excel. Probá guardarlo de nuevo como .xlsx o como CSV');
    }
  } else if (file.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) {
    throw badRequest('Es un Excel del formato viejo (.xls). Guardalo como .xlsx o como CSV');
  } else {
    const utf8 = file.toString('utf8');
    // El CSV que guarda Excel en Windows suele venir en latin1.
    sheets = [{ name: 'CSV', rows: parseCsv(utf8.includes('\uFFFD') ? file.toString('latin1') : utf8) }];
  }
  const clean = sheets
    .map((s) => ({ name: s.name, rows: s.rows.map((row) => row.slice(0, MAX_COLUMNS).map(cellText)) }))
    .filter((s) => s.rows.some((row) => row.some(Boolean)));
  if (clean.length === 0) throw badRequest('El archivo está vacío');
  if (clean.reduce((acc, s) => acc + s.rows.length, 0) > MAX_ROWS) {
    throw badRequest(`El archivo tiene más de ${MAX_ROWS} filas. Dividilo en partes`);
  }
  return clean;
}
