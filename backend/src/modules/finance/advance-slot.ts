/** La cuota que se adelanta y cómo se reparte lo que entra. Reglas puras: sin base ni ledger. */

export interface AdvanceSlot {
  year: number;
  month: number;
  /** Null en la cuota por cuenta (club sin disciplinas). */
  personId: string | null;
  /** Null en la cuota social y en la cuota por cuenta. */
  disciplineId: string | null;
}

export const slotKey = (s: AdvanceSlot) => `${s.year}-${s.month}|${s.personId ?? ''}|${s.disciplineId ?? ''}`;

/** De la cuota más vieja a la más nueva; dentro del mes, un orden fijo. */
export const oldestFirst = (a: AdvanceSlot, b: AdvanceSlot) => {
  const byMonth = a.year - b.year || a.month - b.month;
  if (byMonth !== 0) return byMonth;
  const [x, y] = [slotKey(a), slotKey(b)];
  return x < y ? -1 : x > y ? 1 : 0;
};

/**
 * Qué cuotas cotizadas se reservan con lo que de verdad entró. Primero se cubre la deuda; lo que no alcance para una
 * cuota no se reserva y se informa como faltante. Una cuota ya emitida e impaga es parte de esa deuda. La prioridad es
 * siempre de la cuota más vieja a la más nueva, sin importar en qué orden se eligieron.
 */
export function planIntentAdvances<T extends AdvanceSlot & { amountCents: bigint }>(
  quoted: readonly T[],
  taken: ReadonlySet<string>,
  owedSlots: ReadonlySet<string>,
  amountCents: bigint,
  debtCents: bigint,
): { reserve: T[]; shortCents: bigint } {
  let left = amountCents > debtCents ? amountCents - debtCents : 0n;
  let shortCents = 0n;
  const reserve: T[] = [];
  for (const quote of [...quoted].sort(oldestFirst)) {
    const key = slotKey(quote);
    if (taken.has(key)) continue;
    if (owedSlots.has(key)) {
      if (amountCents < debtCents) shortCents += quote.amountCents;
    } else if (quote.amountCents > left) shortCents += quote.amountCents;
    else {
      left -= quote.amountCents;
      reserve.push(quote);
    }
  }
  return { reserve, shortCents };
}
