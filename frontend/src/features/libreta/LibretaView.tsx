import { useRef, type ReactNode } from 'react';
import { monthName, plural, shortMonth } from '../../shared/utils/format';
import { type CellState, cellKey, cellVoice, hasCharges, type Libreta, type LibretaCell, type LibretaLine, monthlyPrice, paidKeys, stripPaths, tenths } from './libreta';

const NONE: ReadonlySet<string> = new Set();
const amount = (cents: number) => Math.ceil(cents / 100).toLocaleString('es-AR');

function Inside({ cell, fresh }: { cell: LibretaCell; fresh: boolean }): ReactNode {
  switch (cell.state) {
    case 'PAID': return <i className={fresh ? 'stamp fresh' : 'stamp'}>{cell.paidOn ? Number(cell.paidOn.slice(8, 10)) : ''}</i>;
    case 'DUE': case 'PARTIAL': {
      const text = amount(cell.remainingCents);
      return <b className={text.length > 6 ? 'num long' : 'num'}>{text}</b>;
    }
    case 'SCHOLARSHIP': return <i className="stamp outline">beca</i>;
    case 'VOIDED': return <i className="void">anulado</i>;
    case 'NO_CHARGE': return <i className="dash" />;
    case 'NOT_ISSUED': return null;
  }
}

/** Una cuota del año: doce casilleros. Lo que se ve y lo que se escucha salen del mismo dato. */
export function LibretaRow({ line, title, detail, owner, fresh = NONE }: { line: LibretaLine; title?: string; detail?: string; owner: string; fresh?: ReadonlySet<string> }) {
  const price = monthlyPrice(line);
  return (
    <section className="libreta">
      <header><h3>{title ?? line.name}{detail && <span>{detail}</span>}</h3>{price && <p className="num">{price}</p>}</header>
      <ol className="year">
        {line.months.map((cell) => (
          <li key={cell.month} className={`c-${cell.state}`}>
            <span className="sr">{cellVoice(cell)}</span>
            <span className="month" aria-hidden="true">{shortMonth(cell.month)}</span>
            <span className="inside" aria-hidden="true"><Inside cell={cell} fresh={fresh.has(cellKey(owner, line, cell.month))} /></span>
          </li>
        ))}
      </ol>
    </section>
  );
}

const LEGEND: [CellState, string, string][] = [
  ['PAID', 'P', 'Pagó, con el día'], ['DUE', 'D', 'Debe'], ['PARTIAL', 'A', 'Pagó una parte, falta el resto'],
  ['SCHOLARSHIP', 'B', 'Beca'], ['VOIDED', 'X', 'Anulado'], ['NO_CHARGE', 'N', 'No se cobra'],
];
const Marks = ({ tira }: { tira: string }) => stripPaths(tira).map(([state, d]) => <path key={state} className={`s-${state}`} d={d} />);

/** Solo explica los estados que están a la vista. */
export function Legend({ lines }: { lines: LibretaLine[] }) {
  const present = new Set(lines.flatMap((l) => l.months.map((c) => c.state)));
  return (
    <ul className="legend">
      {LEGEND.filter(([state]) => present.has(state)).map(([state, letter, text]) => (
        <li key={state}><svg width="10" height="12" viewBox="-1 0 10 12" aria-hidden="true"><Marks tira={letter} /></svg>{text}</li>
      ))}
    </ul>
  );
}

/** Los doce meses en un renglón de lista. */
export function Strip({ tira, monthsOwed }: { tira: string; monthsOwed: number }) {
  return (
    <span className="strip">
      {tira && <svg width="118" height="12" viewBox="0 0 118 12" aria-hidden="true"><Marks tira={tira} /></svg>}
      {monthsOwed > 0 && <span className="sr">Debe {plural(monthsOwed, 'mes', 'meses')}</span>}
    </span>
  );
}

/** Porcentaje sobre diez casilleros. El número va siempre escrito al lado. */
export function Tenths({ percent, size }: { percent: number; size?: 'big' | 'mini' }) {
  return (
    <span className={size ? `tenths ${size}` : 'tenths'} aria-hidden="true">
      {tenths(percent).map((fill, i) => <i key={i}>{fill > 0 && <b className={`f${fill}`} />}</i>)}
    </span>
  );
}

/**
 * Meses que se pagaron desde que se abrió la pantalla: son los que se sellan con animación.
 * La primera carga de cada cuenta no anima nada.
 */
export function useFreshCells(key: string, libreta: Libreta | null): ReadonlySet<string> {
  const base = useRef<{ key: string; paid: Set<string> } | null>(null);
  if (!libreta) return NONE;
  const paid = paidKeys(libreta);
  if (base.current?.key !== key) base.current = { key, paid };
  const before = base.current.paid;
  return new Set([...paid].filter((k) => !before.has(k)));
}

/** Filas de una persona, en el orden de la API, sin las que no cobraron nada en el año. */
export const linesOf = (libreta: Libreta, personId: string | null) => libreta.people.find((p) => p.personId === personId)?.lines.filter(hasCharges) ?? [];

export const noFeesText = (year: number) => `Todavía no hay cuotas en ${year}. Aparecen acá cuando el club emite un mes, desde ${monthName(1)}.`;
