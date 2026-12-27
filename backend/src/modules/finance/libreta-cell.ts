/**
 * Un casillero de la libreta: una cuota (social o de una disciplina) de un mes. Función pura: el estado se
 * DERIVA del ledger cada vez, nunca se guarda (regla 1).
 *
 * Estados:
 *  - `PAID`        lo que había que pagar está pago; `paidOn` es el día (hora de Argentina) en que se terminó de pagar.
 *  - `DUE`         adeudado, sin ningún pago; `overdue` dice si ya venció.
 *  - `PARTIAL`     pagó una parte; `remainingCents` es lo que falta.
 *  - `VOIDED`      el club no lo cobra: cuota anulada o bonificada por completo (no es beca).
 *  - `SCHOLARSHIP` becado: una beca (total) lo dejó en cero.
 *  - `NO_CHARGE`   sin cobro: el mes ya se emitió y esta cuota no se cobró (fuera de temporada, gratis, sin inscripción).
 *  - `NOT_ISSUED`  todavía no se emitió el mes.
 */
export type CellState = 'PAID' | 'DUE' | 'PARTIAL' | 'VOIDED' | 'SCHOLARSHIP' | 'NO_CHARGE' | 'NOT_ISSUED';

export interface CellCharge {
  amountCents: bigint;
  /** Bonificado o anulado. */
  adjustedCents: bigint;
  hasVoid: boolean;
  hasScholarship: boolean;
  /** Aplicado de pagos no revertidos. */
  paidCents: bigint;
  /** Día del último pago aplicado, `YYYY-MM-DD` en hora de Argentina. */
  lastPaidOn: string | null;
  dueDate: string;
}

export interface LibretaCell {
  month: number;
  state: CellState;
  dueDate: string | null;
  /** Precio base de la cuota. */
  amountCents: bigint;
  /** Descuentos y anulaciones. */
  adjustedCents: bigint;
  /** Lo que se cobra: base − descuentos. */
  netCents: bigint;
  paidCents: bigint;
  remainingCents: bigint;
  /** Solo `PAID`: el día en que se terminó de pagar. */
  paidOn: string | null;
  /** Falta pagar algo y el vencimiento ya pasó. */
  overdue: boolean;
}

export function resolveCell(
  month: number,
  charges: readonly CellCharge[],
  periodIssued: boolean,
  today: string,
): LibretaCell {
  if (charges.length === 0) {
    return {
      month, state: periodIssued ? 'NO_CHARGE' : 'NOT_ISSUED', dueDate: null, amountCents: 0n, adjustedCents: 0n,
      netCents: 0n, paidCents: 0n, remainingCents: 0n, paidOn: null, overdue: false,
    };
  }
  let amountCents = 0n;
  let adjustedCents = 0n;
  let paidCents = 0n;
  let hasScholarship = false;
  let dueDate = charges[0]!.dueDate;
  let paidOn: string | null = null;
  let pastDue = false;
  for (const c of charges) {
    amountCents += c.amountCents;
    adjustedCents += c.adjustedCents;
    paidCents += c.paidCents;
    hasScholarship ||= c.hasScholarship;
    if (c.dueDate < dueDate) dueDate = c.dueDate;
    // Vencido es cada cargo por su fecha: uno pago con vencimiento viejo no vence a los demás del casillero.
    pastDue ||= c.dueDate < today && c.amountCents - c.adjustedCents - c.paidCents > 0n;
    if (c.lastPaidOn && (!paidOn || c.lastPaidOn > paidOn)) paidOn = c.lastPaidOn;
  }
  const netCents = amountCents - adjustedCents;
  const remainingCents = netCents - paidCents > 0n ? netCents - paidCents : 0n;
  const base = { month, dueDate, amountCents, adjustedCents, netCents, paidCents, remainingCents };
  if (netCents <= 0n) {
    return { ...base, state: hasScholarship ? 'SCHOLARSHIP' : 'VOIDED', paidOn: null, overdue: false };
  }
  if (remainingCents === 0n) return { ...base, state: 'PAID', paidOn, overdue: false };
  return { ...base, state: paidCents > 0n ? 'PARTIAL' : 'DUE', paidOn: null, overdue: pastDue };
}

/** Letra de cada estado en la miniatura de la lista (la misma del prototipo). De peor a mejor, para elegir el peor del mes. */
const LETTER: Record<CellState, string> = {
  NO_CHARGE: 'N', VOIDED: 'X', NOT_ISSUED: 'F', SCHOLARSHIP: 'B', PAID: 'P', PARTIAL: 'A', DUE: 'D',
};
const SEVERITY = 'NXFBPAD';

/** Miniatura de 12 letras: el peor estado de cada mes entre todas las cuotas de la persona. */
export function worstPerMonth(cellsByLine: readonly (readonly LibretaCell[])[]): string {
  let out = '';
  for (let m = 1; m <= 12; m += 1) {
    let worst = 'N';
    for (const line of cellsByLine) {
      const cell = line.find((c) => c.month === m);
      const letter = cell ? LETTER[cell.state] : 'N';
      if (SEVERITY.indexOf(letter) > SEVERITY.indexOf(worst)) worst = letter;
    }
    out += worst;
  }
  return out;
}
