import type { ReactNode } from 'react';
import { ChevronIcon } from '../../shared/components/icons';
import { Money, Seal } from '../../shared/components/ui';
import { capital, monthName, pesos, shortMonth } from '../../shared/utils/format';
import { activeMonths, cellVoice, groupsOf, type Libreta, type LibretaCell, otherYearsRows, owedRows } from './libreta';

/** Importe de una celda: sin el signo, que se repetiría en cada mes. */
const amount = (cents: number) => pesos(cents).slice(2);

function Cell({ cell }: { cell: (LibretaCell & { lateFee: LibretaCell | null }) | undefined }) {
  if (!cell || cell.state === 'NOT_ISSUED') return <td className="num" />;
  const late = cell.lateFee?.remainingCents ?? 0;
  const shown: Record<Exclude<LibretaCell['state'], 'NOT_ISSUED'>, ReactNode> = {
    PAID: <Seal />, NO_CHARGE: '–', SCHOLARSHIP: 'beca', VOIDED: 'anulado',
    DUE: cell.overdue ? <b>{amount(cell.remainingCents)}</b> : amount(cell.remainingCents),
    PARTIAL: <><b>{amount(cell.remainingCents)}</b><small>de {amount(cell.netCents)}</small></>,
  };
  return <td className="num"><span className="sr">{cellVoice(cell)}</span><span aria-hidden="true">{shown[cell.state]}{late > 0 && <small className="late">+ <b>{amount(late)}</b> recargo</small>}</span></td>;
}

/** Las cuotas del año: una fila por cuota, agrupadas por integrante (salvo con `flat`), y solo los meses con movimiento. */
export function YearTable({ libreta: l, flat }: { libreta: Libreta; flat?: boolean }) {
  const groups = groupsOf(l);
  const months = activeMonths(groups);
  const other = otherYearsRows(l);
  if (groups.length === 0 && other.length === 0) return <p>Todavía no hay cuotas en {l.year}. Aparecen acá cuando el club emite un mes.</p>;
  const states = new Set(groups.flatMap((g) => g.lines.flatMap((line) => line.months.filter((c) => months.includes(c.month)).map((c) => c.state))));
  const paid = states.has('PAID');
  const legend = [states.has('NO_CHARGE') && '– no se cobra', states.has('PARTIAL') && '«de»: ya pagó una parte',
    groups.some((g) => g.lines.some((line) => line.totals.lateFeeDebtCents > 0)) && '«recargo»: recargo por mora, aparte de la cuota'].filter(Boolean).join(', ');
  const owes = (cents: number) => <td className="num">{cents > 0 ? <b>{amount(cents)}</b> : '0'}</td>;
  return (
    <>
      <div className="table scroll year-table" tabIndex={0} role="region" aria-label={`Cuotas ${l.year}`}>
        <table>
          <thead><tr><th scope="col">Cuota</th>{months.map((m) => <th key={m} scope="col" className="num"><abbr title={capital(monthName(m))}>{shortMonth(m)}</abbr></th>)}<th scope="col" className="num">Debe</th></tr></thead>
          {groups.map((g) => {
            // «De la cuenta» es una sola fila: no lleva título propio.
            const titled = g.key !== '' && !flat;
            return (
              <tbody key={g.key}>
                {titled && <tr className="group"><th scope="rowgroup" colSpan={g.lines.length > 1 ? months.length + 1 : months.length + 2}>{g.name}</th>{g.lines.length > 1 && owes(g.debtCents)}</tr>}
                {g.lines.map((line) => (
                  <tr key={line.disciplineId ?? ''}>
                    <th scope="row" className={titled ? 'in' : undefined}>{flat && g.key === '' ? 'Otros cargos' : line.name}</th>
                    {months.map((m) => <Cell key={m} cell={line.months.find((c) => c.month === m)} />)}
                    {owes(line.totals.debtCents)}
                  </tr>
                ))}
              </tbody>
            );
          })}
          {other.length > 0 && <tbody>{other.map((r) => <tr key={r.name}><th scope="row" colSpan={months.length + 1}>{r.detail ? `${r.name}, ${r.detail.toLowerCase()}` : r.name}</th>{owes(r.cents)}</tr>)}</tbody>}
        </table>
      </div>
      {(paid || legend) && <small>{paid && <><Seal /> pagado{legend && ', '}</>}{legend}</small>}
    </>
  );
}

/** Lo mismo, solo con lo que falta pagar: para el celular. Un desplegable por integrante, o todo seguido con `flat`. */
export function OwedList({ libreta: l, flat }: { libreta: Libreta; flat?: boolean }) {
  const groups = groupsOf(l).filter((g) => g.debtCents > 0);
  return (
    <div className="owed">
      {groups.map((g, i) => flat || g.key === '' ? owedRows(g).map((r) => (
        <p key={`${g.key}.${r.key}`}><span>{flat && g.key === '' && !r.key.endsWith('+') ? 'Otros cargos' : r.name}<small>{r.detail}</small></span><Money cents={r.cents} strong /></p>
      )) : (
        <details key={g.key} open={i === 0}>
          <summary><span><ChevronIcon size={16} />{g.name}</span><Money cents={g.debtCents} /></summary>
          {owedRows(g).map((r, _, rows) => <p key={r.key}><span>{r.name}<small>{r.detail}</small></span>{rows.length > 1 && <Money cents={r.cents} />}</p>)}
        </details>
      ))}
      {otherYearsRows(l).map((r) => <p key={r.name}><span>{r.name}{r.detail && <small>{r.detail}</small>}</span><Money cents={r.cents} strong /></p>)}
    </div>
  );
}
