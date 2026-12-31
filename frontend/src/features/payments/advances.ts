import type { Advance, AdvanceOptions, AdvanceSlot, PaymentReviews, PublicAdvance, PublicStatement } from '../../shared/types/api';
import { capital, monthName, pesos, plural } from '../../shared/utils/format.ts';

/** Una cuota que se puede adelantar, igual para el club, el socio y el link público. */
export interface Advanceable { key: string; year: number; month: number; who: string; name: string | null; discipline: string | null; cents: number; available: boolean }

/** «Ibarra, Camila» → «Camila». */
const first = (name: string | null) => name?.split(', ').at(-1) ?? null;
export const slotKey = (s: AdvanceSlot) => [s.year, s.month, s.personId ?? '', s.disciplineId ?? ''].join('|');

export const fromOptions = ({ options }: AdvanceOptions): Advanceable[] => options.map((o) => ({
  key: slotKey(o), year: o.year, month: o.month, who: o.personId ?? '', name: first(o.personName), discipline: o.disciplineName, cents: o.amountCents, available: o.status === 'AVAILABLE',
}));
export const fromPublic = (s: Pick<PublicStatement, 'advanceOptions'>): Advanceable[] => s.advanceOptions.map((o) => ({
  key: o.ref, year: o.year, month: o.month, who: o.firstName ?? '', name: o.firstName, discipline: o.disciplineName, cents: o.amountCents, available: o.available,
}));
/** Lo que se manda a la API: qué cuotas, sin importes. */
export const slotsOf = ({ options }: AdvanceOptions, chosen: ReadonlySet<string>): AdvanceSlot[] =>
  options.filter((o) => chosen.has(slotKey(o))).map(({ year, month, personId, disciplineId }) => ({ year, month, personId, disciplineId }));

export const totalOf = (items: readonly Advanceable[], chosen: ReadonlySet<string>) => items.reduce((sum, i) => (chosen.has(i.key) ? sum + i.cents : sum), 0);

/** Los integrantes, para elegir de quién se adelanta. */
export function peopleIn(items: readonly Advanceable[]): { who: string; name: string }[] {
  const people = new Map(items.filter((i) => i.name !== null).map((i) => [i.who, i.name!]));
  return [...people].map(([who, name]) => ({ who, name }));
}

/** Qué cuota es: «Fútbol (Camila)», «Cuota social (Tomás)» o nada si la cuota es de la familia entera. */
export function feeOf(a: { name: string | null; discipline: string | null }): string {
  if (a.name === null) return a.discipline ?? '';
  return `${a.discipline ?? 'Cuota social'} (${a.name})`;
}

export interface MonthRow { key: string; label: string; items: Advanceable[]; cents: number; detail: string }

/** Un renglón por mes con lo que queda por adelantar. `who` deja solo lo de un integrante. */
export function monthsOf(items: readonly Advanceable[], who: string | null = null): MonthRow[] {
  const months = new Map<string, Advanceable[]>();
  for (const item of items) {
    if (who !== null && item.who !== who) continue;
    const key = `${item.year}-${String(item.month).padStart(2, '0')}`;
    months.set(key, [...(months.get(key) ?? []), item]);
  }
  return [...months].sort(([a], [b]) => a.localeCompare(b)).map(([key, all]) => {
    const open = all.filter((i) => i.available);
    const names = open.map(feeOf).filter(Boolean);
    const done = all.length - open.length;
    return {
      key, items: open, cents: open.reduce((sum, i) => sum + i.cents, 0), label: `${capital(monthName(all[0]!.month))} ${all[0]!.year}`,
      detail: open.length === 0 ? 'Ya está adelantada' : [names.length > 3 ? plural(names.length, 'cuota', 'cuotas') : names.join(', '), done > 0 && `Ya adelantadas: ${done}`].filter(Boolean).join('. '),
    };
  });
}

/** Una cuota ya adelantada, con el nombre que se lee en la pantalla. */
export const advancedLabel = (a: Advance | PublicAdvance) => ({
  month: `${capital(monthName(a.month))} ${a.year}`,
  fee: feeOf({ name: 'firstName' in a ? a.firstName : first(a.personName), discipline: a.disciplineName }),
});
/** Las que siguen a la espera: las aplicadas ya figuran como cuota paga y las liberadas dejaron de ser un adelanto. */
export const waiting = <T extends Advance | PublicAdvance>(advances: readonly T[]): T[] =>
  advances.filter((a) => !('status' in a) || (a.status !== 'APPLIED' && a.status !== 'RELEASED'));

/** Lo que un recibo cuenta de cada adelanto: siempre lo que se pagó, aunque la cuota ya se haya emitido, y qué pasó después. */
export const receiptAdvances = (advances: readonly (Advance | PublicAdvance)[]) => advances.map((a) => {
  const { month, fee } = advancedLabel(a);
  const status = 'status' in a ? a.status : 'PENDING';
  const used = 'status' in a ? a.appliedCents : 0;
  return {
    name: [month, fee].filter(Boolean).join(', '), cents: a.amountCents,
    note: {
      PENDING: a.priceFrozen ? 'Si la cuota sube, no se cobra la diferencia' : 'Si la cuota sube, después se cobra la diferencia',
      APPLIED: 'Ya se usó para pagar esa cuota', SURPLUS: `La cuota costó ${pesos(used)}. El club revisa qué hacer con el resto`,
      NO_CHARGE: 'Esa cuota no se cobró. El club lo está revisando', RELEASED: 'Lo que no se usó volvió a la cuenta de la familia',
    }[status],
  };
});

/** Por qué un pago espera que alguien lo mire: puede sobrar, faltar, haberse devuelto una parte y no saberse cuándo se pagó. */
export const reviewFacts = (r: PaymentReviews['excess'][number]): string => [
  r.reason === 'PRICE_UNCONFIRMED' && `La cuota que adelantó subió${r.riseCents ? ` ${pesos(r.riseCents)}` : ''} y el medio de cobro no informó cuándo pagó: no se le conservó el precio`,
  r.excessCents > 0 && `Sobran ${pesos(r.excessCents)}`,
  r.shortCents > 0 && `Faltaron ${pesos(r.shortCents)} para las cuotas que quiso adelantar`,
  r.refundedCents > 0 && `Se devolvieron ${pesos(r.refundedCents)}`,
].filter(Boolean).join('. ');

/** El importe que se propone cobrar: la deuda y lo que se adelanta. Lo que la persona escribió nunca se cambia solo. */
export const amountShown = (typed: string | null, dueCents: number): string => typed ?? (dueCents > 0 ? pesos(dueCents).slice(2) : '');

/** Qué falta o sobra entre lo que entró y lo que se quiere cubrir. */
export function balanceOf({ amountCents, debtCents, advanceCents }: { amountCents: number; debtCents: number; advanceCents: number }) {
  const left = amountCents - debtCents - advanceCents;
  return { excessCents: Math.max(left, 0), shortCents: advanceCents > 0 ? Math.max(-left, 0) : 0 };
}
