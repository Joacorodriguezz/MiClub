/** Montos: la API los manda como enteros de centavos. Los centavos se escriben solo si hay. */
export function pesos(cents: number): string {
  const value = BigInt(Math.abs(cents));
  const rest = value % 100n;
  const text = `$\u00a0${(value / 100n).toLocaleString('es-AR')}${rest > 0n ? `,${String(rest).padStart(2, '0')}` : ''}`;
  return cents < 0 ? `-${text}` : text;
}

/**
 * Lee un monto escrito a mano ("15.000", "15000,50", "$ 1.234,5") y lo pasa a centavos
 * sin usar decimales. Null si es ambiguo o inválido.
 */
export function parsePesos(input: string): number | null {
  const text = input.replace(/[\s$]/g, '');
  const match = /^(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const cents = Number(match[1]!.replace(/\./g, '')) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}

/** `YYYY-MM-DD` → `DD/MM/YYYY`, sin pasar por `Date` para no correr el día. */
export const day = (date: string) => date.slice(0, 10).split('-').reverse().join('/');

/** `YYYY-MM-DD` o instante ISO → `5/12`, el día en Argentina. Con el año solo si no es el actual. */
export function shortDay(value: string): string {
  const [year, month, date] = (value.length > 10 ? today(new Date(value)) : value).split('-').map(Number) as [number, number, number];
  return `${date}/${month}${year === Number(today().slice(0, 4)) ? '' : `/${year}`}`;
}

const inArgentina = new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Buenos_Aires', dateStyle: 'short', timeStyle: 'short', hour12: false,
});
export const moment = (iso: string) => inArgentina.format(new Date(iso));

/** Hoy en Argentina, `YYYY-MM-DD`. */
export const today = (now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(now);

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
export const periodName = (p: { year: number; month: number }) => `${MONTHS[p.month - 1]} ${p.year}`;

export const monthName = (month: number) => MONTHS[month - 1]!;
export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
export const plural = (n: number, one: string, many: string) => `${n.toLocaleString('es-AR')} ${n === 1 ? one : many}`;

export const shortMonth = (month: number) => MONTHS[month - 1]!.slice(0, 3);

/** Iniciales para el escudo: saltea las palabras que comparten casi todos los clubes. */
export function initials(name: string): string {
  const words = name.split(/\s+/).filter((w) => /^\p{L}/u.test(w) && !/^(de|del|la|las|el|los|y|e)$/i.test(w));
  const own = words.filter((w) => !/^(club|social|deportivo|deportiva|atl[eé]tico|atl[eé]tica|cultural|biblioteca|asociaci[oó]n|sociedad|fomento|centro)$/i.test(w));
  return (own.length > 0 ? own : words).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || 'MC';
}

/** Cómo queda la cuenta después de un pago. Es una vista previa: el saldo real lo devuelve la API. */
export function afterPayment(debtCents: number, creditCents: number, amountCents: number) {
  return {
    debtCents: Math.max(debtCents - amountCents, 0),
    creditCents: creditCents + Math.max(amountCents - debtCents, 0),
  };
}

export const METHODS = { CASH: 'Efectivo', TRANSFER: 'Transferencia', MERCADO_PAGO: 'Mercado Pago', OTHER: 'Otro' } as const;

export interface PastedTransfer {
  occurredOn: string;
  description: string;
  amountCents: number;
  externalReference?: string;
}

/** Movimientos pegados del home banking: fecha, descripción, monto y referencia opcional. */
export function parseTransfers(text: string): { transfers: PastedTransfer[]; invalidLines: number[] } {
  const transfers: PastedTransfer[] = [];
  const invalidLines: number[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (!line.trim()) return;
    const [date = '', description = '', amount = '', reference = ''] = line.split(/\t|;/).map((cell) => cell.trim());
    const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date);
    const cents = parsePesos(amount);
    if (!match || !description || !cents) {
      invalidLines.push(index + 1);
      return;
    }
    transfers.push({
      occurredOn: `${match[3]}-${match[2]!.padStart(2, '0')}-${match[1]!.padStart(2, '0')}`,
      description, amountCents: cents, ...(reference ? { externalReference: reference } : {}),
    });
  });
  return { transfers, invalidLines };
}
