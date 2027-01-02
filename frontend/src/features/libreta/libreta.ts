import type { Statement } from '../../shared/types/api';
import { monthName, pesos, shortDay, shortMonth, today } from '../../shared/utils/format.ts';

/** Libreta anual como la devuelve la API. El estado de cada mes lo deriva el servidor del ledger: acá solo se dibuja. */
export type CellState = 'PAID' | 'DUE' | 'PARTIAL' | 'VOIDED' | 'SCHOLARSHIP' | 'NO_CHARGE' | 'NOT_ISSUED';
export interface LibretaCell {
  month: number; state: CellState; dueDate: string | null; amountCents: number; adjustedCents: number; netCents: number;
  paidCents: number; remainingCents: number; paidOn: string | null; overdue: boolean;
}
export interface LibretaLine {
  disciplineId: string | null; name: string;
  /** `lateFee`: el recargo por mora de esa cuota, aparte. */
  months: (LibretaCell & { lateFee: LibretaCell | null })[];
  /** Con los recargos; `lateFeeDebtCents` es la parte de la deuda que son recargos. */
  totals: { paidCents: number; debtCents: number; overdueCents: number; lateFeeDebtCents: number };
}
export interface Owed { debtCents: number; overdueCents: number }
export interface PersonLibreta { personId: string; name: string; status: 'ACTIVE' | 'SUSPENDED' | 'INACTIVE'; lines: LibretaLine[]; totals: Owed }
export interface Libreta {
  year: number; today: string; people: PersonLibreta[];
  /** «De la cuenta»: lo del año que no es cuota de un integrante. */
  accountLine: LibretaLine | null;
  /** `lateFeeDebtCents`: la parte que son recargos por mora. */
  otherYears: Owed & { lateFeeDebtCents: number }; totals: Owed;
}

/** ¿Hubo algo para cobrar en el año? Las filas sin ningún cargo no se dibujan. */
export const hasCharges = (line: LibretaLine) => line.months.some((c) => c.state !== 'NO_CHARGE' && c.state !== 'NOT_ISSUED');

/** Un mes de la tabla, dicho para un lector de pantalla. */
export function cellVoice(cell: LibretaCell & { lateFee?: LibretaCell | null }): string {
  const late = cell.lateFee?.remainingCents ?? 0;
  return `${feeVoice(cell)}${late > 0 ? `. Debe ${pesos(late)} de recargo por mora` : ''}`;
}

function feeVoice(cell: LibretaCell): string {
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

/** Un integrante, o lo que se cobró a la cuenta entera, con sus cuotas del año. */
export interface Group { key: string; name: string; debtCents: number; lines: LibretaLine[] }

/** Las filas de la tabla del año, agrupadas por integrante. Lo que no se cobró en el año no aparece. */
export function groupsOf(l: Libreta): Group[] {
  const groups = l.people.map((p) => ({ key: p.personId, name: p.name.split(', ').at(-1)!, lines: p.lines.filter(hasCharges) }));
  if (l.accountLine && hasCharges(l.accountLine)) groups.push({ key: '', name: l.accountLine.name, lines: [l.accountLine] });
  return groups.filter((g) => g.lines.length > 0).map((g) => ({ ...g, debtCents: g.lines.reduce((sum, line) => sum + line.totals.debtCents, 0) }));
}

/** Solo los meses de la temporada con movimiento: los que tienen algo cobrado o anulado en alguna fila. */
export function activeMonths(groups: Group[]): number[] {
  const months = groups.flatMap((g) => g.lines.flatMap((line) => line.months.filter((c) => c.state !== 'NO_CHARGE' && c.state !== 'NOT_ISSUED').map((c) => c.month)));
  return [...new Set(months)].sort((a, b) => a - b);
}

/** Lo que falta pagar de un grupo, un renglón por cuota y otro por su recargo por mora. */
export function owedRows(group: Group): { key: string; name: string; detail: string; cents: number }[] {
  return group.lines.flatMap((line) => {
    const late = line.totals.lateFeeDebtCents;
    const fees = line.totals.debtCents - late;
    const key = line.disciplineId ?? '';
    return [
      ...(fees > 0 ? [{ key, name: line.name, detail: owedMonths(line), cents: fees }] : []),
      ...(late > 0 ? [{ key: `${key}+`, name: 'Recargo por mora', detail: `${line.name}, ${owedMonths(line, true)}`, cents: late }] : []),
    ];
  });
}

/** Lo que se debe de otros años, con los recargos por mora aparte, igual que en los del año. */
export function otherYearsRows({ otherYears: { debtCents, lateFeeDebtCents: late } }: Pick<Libreta, 'otherYears'>): { name: string; detail?: string; cents: number }[] {
  return [
    ...(debtCents > late ? [{ name: 'De otros años', cents: debtCents - late }] : []),
    ...(late > 0 ? [{ name: 'Recargo por mora', detail: 'De otros años', cents: late }] : []),
  ];
}

/** «sep a dic, 4 meses», «may y jul, 2 meses» o «marzo». Con `late`, los meses con recargo por mora sin pagar. */
export function owedMonths(line: LibretaLine, late = false): string {
  const months = line.months.filter((c) => (late ? c.lateFee?.remainingCents ?? 0 : c.remainingCents) > 0).map((c) => c.month);
  if (months.length <= 1) return months.map(monthName).join('');
  const names = months.map(shortMonth);
  const together = months.at(-1)! - months[0]! === months.length - 1;
  const text = together && months.length > 2 ? `${names[0]} a ${names.at(-1)}` : `${names.slice(0, -1).join(', ')} y ${names.at(-1)}`;
  return `${text}, ${months.length} meses`;
}

export interface Movement {
  key: string; date: string; text: string;
  /** Positivo: se le cobra. Negativo: pagó o se le descontó. */
  amountCents: number;
  /** Lo que debía la familia después de este movimiento. Negativo: a favor. */
  balanceCents: number;
  chargeId?: string; paymentId?: string;
}

const FREEZE = 'PRICE_FREEZE';
/** Cómo se llama un ajuste. Uno negativo deshace otro: la cuota vuelve a su precio. */
export const adjustmentName = (a: Pick<Statement['charges'][number]['adjustments'][number], 'type' | 'kind' | 'amountCents'>): string => {
  if (a.kind === FREEZE) return a.amountCents < 0 ? 'Se quitó el precio congelado' : 'Precio congelado por adelantar';
  if (a.type === 'VOID') return 'Anulación';
  return a.amountCents < 0 ? 'Se quitó una bonificación' : 'Bonificación';
};

/**
 * Cuenta corriente de la familia, de lo más nuevo a lo más viejo. Los descuentos automáticos y las becas ya vienen
 * restados de su cuota; lo que hizo una persona (bonificar, anular, revertir) y el precio congelado son un renglón aparte.
 */
export function movements(statement: Pick<Statement, 'charges' | 'payments'>): Movement[] {
  const rows: (Omit<Movement, 'balanceCents'> & { order: number })[] = [];
  for (const c of statement.charges) {
    // Un recargo va en su fecha, no al principio del mes de la cuota.
    const date = c.period && !c.lateFee ? `${c.period.year}-${String(c.period.month).padStart(2, '0')}-01` : c.dueDate;
    const automatic = c.adjustments.filter((a) => a.kind !== null && a.kind !== FREEZE).reduce((sum, a) => sum + a.amountCents, 0);
    if (c.amountCents - automatic > 0) rows.push({ key: c.id, date, order: 0, text: c.concept, amountCents: c.amountCents - automatic, chargeId: c.id });
    c.adjustments.forEach((a, i) => {
      if (a.kind !== null && a.kind !== FREEZE) return;
      const on = today(new Date(a.createdAt));
      rows.push({
        key: `${c.id}.${i}`, date: on < date ? date : on, order: 1, amountCents: -a.amountCents, chargeId: c.id,
        text: `${adjustmentName(a)}: ${c.concept}`,
      });
    });
  }
  for (const p of statement.payments) {
    const date = today(new Date(p.paidAt));
    rows.push({ key: p.id, date, order: 2, text: 'Pago', amountCents: -p.amountCents, paymentId: p.id });
    // Lo ya aplicado a cuotas lo ajusta el club a mano: acá cuenta lo que estaba sin usar, igual que en el saldo.
    const returned = p.reversal ? 0 : Math.min(p.refundedCents, p.amountCents - p.appliedCents);
    if (returned > 0) rows.push({ key: `${p.id}.d`, date, order: 3, text: 'Devolución de parte del pago', amountCents: returned, paymentId: p.id });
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
