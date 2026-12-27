import type { Statement } from '../../shared/types/api';
import { monthName, pesos, shortDay, today } from '../../shared/utils/format.ts';

/** Libreta anual como la devuelve la API. El estado de cada mes lo deriva el servidor del ledger: acá solo se dibuja. */
export type CellState = 'PAID' | 'DUE' | 'PARTIAL' | 'VOIDED' | 'SCHOLARSHIP' | 'NO_CHARGE' | 'NOT_ISSUED';
export interface LibretaCell {
  month: number; state: CellState; dueDate: string | null; amountCents: number; adjustedCents: number; netCents: number;
  paidCents: number; remainingCents: number; paidOn: string | null; overdue: boolean;
}
export interface LibretaLine {
  disciplineId: string | null; name: string; months: LibretaCell[];
  totals: { paidCents: number; debtCents: number; overdueCents: number };
}
export interface PersonLibreta { personId: string; name: string; status: 'ACTIVE' | 'SUSPENDED' | 'INACTIVE'; lines: LibretaLine[]; tira: string }
export interface Libreta { year: number; today: string; people: PersonLibreta[]; accountLine: LibretaLine | null }

/** ¿Hubo algo para cobrar en el año? Las filas sin ningún cargo no se dibujan. */
export const hasCharges = (line: LibretaLine) => line.months.some((c) => c.state !== 'NO_CHARGE' && c.state !== 'NOT_ISSUED');

/** Lo que se paga por mes: sale del último mes cobrado, que es el precio que la familia conoce. */
export function monthlyPrice(line: LibretaLine): string {
  const last = [...line.months].reverse().find((c) => ['PAID', 'DUE', 'PARTIAL', 'SCHOLARSHIP'].includes(c.state));
  if (!last) return '';
  if (last.state === 'SCHOLARSHIP') return 'Beca total';
  return `${pesos(last.netCents)} por mes${last.adjustedCents > 0 ? ', con descuento' : ''}`;
}

/** El casillero, dicho para un lector de pantalla. */
export function cellVoice(cell: LibretaCell): string {
  const month = monthName(cell.month);
  switch (cell.state) {
    case 'PAID': return `${month}: ${cell.paidOn ? `pagó el ${shortDay(cell.paidOn)}` : 'pago'}`;
    case 'DUE': return `${month}: debe ${pesos(cell.remainingCents)}${cell.overdue ? '' : `, vence el ${shortDay(cell.dueDate!)}`}`;
    case 'PARTIAL': return `${month}: pagó una parte, falta ${pesos(cell.remainingCents)}`;
    case 'VOIDED': return `${month}: anulado`;
    case 'SCHOLARSHIP': return `${month}: beca`;
    case 'NO_CHARGE': return `${month}: no se cobra`;
    case 'NOT_ISSUED': return `${month}: todavía no se emitió`;
  }
}

/** Meses pagos, para reconocer los que se acaban de pagar. */
export function paidKeys(libreta: Libreta): Set<string> {
  const keys = new Set<string>();
  const add = (owner: string, line: LibretaLine) => line.months.forEach((c) => { if (c.state === 'PAID') keys.add(cellKey(owner, line, c.month)); });
  for (const p of libreta.people) p.lines.forEach((line) => add(p.personId, line));
  if (libreta.accountLine) add('', libreta.accountLine);
  return keys;
}
export const cellKey = (owner: string, line: LibretaLine, month: number) => `${owner}.${line.disciplineId ?? ''}.${month}`;

/** Lo que debe cada integrante. La deuda sin socio (cuota de la cuenta, matrícula) queda en `account`. */
export function debtByPerson(statement: Pick<Statement, 'charges'>): { people: Map<string, number>; account: number } {
  const people = new Map<string, number>();
  let account = 0;
  for (const c of statement.charges) {
    if (c.personId) people.set(c.personId, (people.get(c.personId) ?? 0) + c.outstandingCents);
    else account += c.outstandingCents;
  }
  return { people, account };
}

export interface Movement {
  key: string; date: string; text: string;
  /** Positivo: se le cobra. Negativo: pagó o se le descontó. */
  amountCents: number;
  /** Lo que debía la familia después de este movimiento. Negativo: a favor. */
  balanceCents: number;
  chargeId?: string; paymentId?: string;
}

/**
 * Cuenta corriente de la familia, de lo más nuevo a lo más viejo. Los descuentos automáticos y las becas ya vienen
 * restados de su cuota; lo que hizo una persona (bonificar, anular, revertir) es un renglón aparte.
 */
export function movements(statement: Pick<Statement, 'charges' | 'payments'>): Movement[] {
  const rows: (Omit<Movement, 'balanceCents'> & { order: number })[] = [];
  for (const c of statement.charges) {
    const date = c.period ? `${c.period.year}-${String(c.period.month).padStart(2, '0')}-01` : c.dueDate;
    const automatic = c.adjustments.filter((a) => a.kind !== null).reduce((sum, a) => sum + a.amountCents, 0);
    if (c.amountCents - automatic > 0) rows.push({ key: c.id, date, order: 0, text: c.concept, amountCents: c.amountCents - automatic, chargeId: c.id });
    c.adjustments.forEach((a, i) => {
      if (a.kind !== null) return;
      const on = today(new Date(a.createdAt));
      rows.push({
        key: `${c.id}.${i}`, date: on < date ? date : on, order: 1, amountCents: -a.amountCents, chargeId: c.id,
        text: `${a.type === 'VOID' ? 'Anulación' : 'Bonificación'}: ${c.concept}`,
      });
    });
  }
  for (const p of statement.payments) {
    const date = today(new Date(p.paidAt));
    rows.push({ key: p.id, date, order: 2, text: 'Pago', amountCents: -p.amountCents, paymentId: p.id });
    if (p.reversal) {
      const on = today(new Date(p.reversal.createdAt));
      rows.push({ key: `${p.id}.r`, date: on < date ? date : on, order: 3, text: 'Pago revertido', amountCents: p.amountCents, paymentId: p.id });
    }
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);
  let balanceCents = 0;
  return rows.map(({ key, date, text, amountCents, chargeId, paymentId }) => (
    { key, date, text, amountCents, chargeId, paymentId, balanceCents: (balanceCents += amountCents) }
  )).reverse();
}

/** Diez casilleros, cada uno el 10 %: cuánto se llena cada uno, en cuartos (0 a 100). */
export const tenths = (percent: number) =>
  Array.from({ length: 10 }, (_, i) => Math.round(Math.max(0, Math.min(1, percent / 10 - i)) * 4) * 25);

const disc = (x: number, r: number) => `M${x + 4 - r} 6a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
/** Dibujo de cada letra de la miniatura. Los meses sin emitir (`F`) quedan en blanco. */
const MARKS: Record<string, (x: number) => string> = {
  P: (x) => disc(x, 3.3),
  D: (x) => `M${x} 0h8v12h-8z`,
  A: (x) => `M${x} 0h8v12h-8zM${x + 1.5} 1.5v4.5h5v-4.5z`,
  B: (x) => disc(x, 2.7),
  X: (x) => `M${x + 1.5} 3.5l5 5m0-5l-5 5`,
  N: (x) => `M${x + 1.5} 6h5`,
};
const drawn = new Map<string, [string, string][]>();
/** Un trazo por estado, no por mes: en una lista de cientos de filas son dos o tres elementos en vez de doce. */
export function stripPaths(tira: string): [string, string][] {
  let paths = drawn.get(tira);
  if (!paths) {
    paths = [...new Set(tira)].filter((s) => MARKS[s]).map((s) => [s, [...tira].map((c, i) => (c === s ? MARKS[s]!(i * 10) : '')).join('')]);
    drawn.set(tira, paths);
  }
  return paths;
}
