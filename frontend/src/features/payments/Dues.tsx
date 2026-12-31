import { useState, type ReactNode } from 'react';
import { CheckIcon } from '../../shared/components/icons';
import { Money, Notice, Stamp } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import type { Payable, PaymentOptions } from '../../shared/types/api';
import { shortDay } from '../../shared/utils/format';
import { type Advanceable, totalOf } from './advances';
import { AdvanceDetails, AdvancePicker } from './AdvancePicker';
import { byPerson, payableLabel } from './checkout';
import { OfflineWays } from './OfflineWays';

/**
 * Elegir cuotas y pagarlas. La misma pieza para el link de WhatsApp y para la cuenta del socio. Todo arranca elegido:
 * pagar lo que se debe es un solo toque. Sin medio online, dice cómo pagar en el club o por transferencia.
 * Adelantar cuotas va después y plegado: hay que pagar toda la deuda, así que elegir un mes vuelve a marcarla entera.
 */
export function Dues({ dues, options, advance, start, children }: {
  dues: Payable[]; options: PaymentOptions; advance?: { items: Advanceable[]; frozen: boolean };
  start: (chargeIds: string[], advances: ReadonlySet<string>) => Promise<{ url: string }>;
  /** Entre lo que se elige y el botón. */ children?: ReactNode;
}) {
  // Se guarda lo que se saca: así una cuota que aparece después también queda elegida.
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [months, setMonths] = useState<ReadonlySet<string>>(new Set());
  const { run, busy, error } = useAction();
  const online = options.paymentMethod?.ready ? options.paymentMethod.name : null;
  const chosen = online !== null ? dues.filter((c) => !skipped.has(c.id)) : dues;
  const groups = byPerson(dues);
  const canAdvance = online !== null && advance !== undefined && advance.items.some((i) => i.available);
  const advanceCents = canAdvance ? totalOf(advance.items, months) : 0;
  const nothing = chosen.length === 0 && advanceCents === 0;
  const row = (c: Payable): ReactNode => (
    <>
      <span>{payableLabel(c.concept, c.person?.name ?? null)}<small>{c.overdue ? 'Venció' : 'Vence'} el {shortDay(c.dueDate)}{c.status === 'PARTIAL' && '. Ya pagaste una parte'}</small></span>
      <Money cents={c.outstandingCents} />
    </>
  );
  const total = <p role="status"><span>Total</span><Money cents={chosen.reduce((sum, c) => sum + c.outstandingCents, 0) + advanceCents} big /></p>;
  return (
    <>
      {groups.map((g) => (
        <section key={g.key} className="dues" aria-label={g.name}>
          {(groups.length > 1 || g.key !== '') && <h2>{g.name}</h2>}
          <ul>
            {g.dues.map((c) => (
              <li key={c.id}>
                {online !== null ? (
                  <label className="due check">
                    <input type="checkbox" checked={!skipped.has(c.id)} disabled={busy} onChange={() => {
                      const next = new Set(skipped);
                      if (!next.delete(c.id)) next.add(c.id);
                      setSkipped(next);
                      // Sin toda la deuda no se puede adelantar.
                      if (next.size > 0) setMonths(new Set());
                    }} />
                    <span className="box"><CheckIcon size={14} /></span>{row(c)}
                  </label>
                ) : <div className="due plain">{row(c)}</div>}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {canAdvance && (
        <AdvanceDetails>
          {dues.length > 0 && <p>Se pagan junto con todo lo que debés.</p>}
          <AdvancePicker items={advance.items} chosen={months} frozen={advance.frozen} disabled={busy} onChange={(next) => {
            setMonths(next);
            if (next.size > 0) setSkipped(new Set());
          }} />
        </AdvanceDetails>
      )}
      {children}
      {dues.length === 0 && nothing ? null : online !== null ? (
        <>
          <details className="other-ways"><summary>Pagar de otra forma</summary><OfflineWays transfer={options.transfer} /></details>
          <div className="pay-foot">
            {total}
            <Notice>{error}</Notice>
            <button type="button" className="wide" disabled={busy || nothing} onClick={() => void run(async () => {
              window.location.assign((await start(chosen.map((c) => c.id), months)).url);
            })}>{busy ? `Abriendo ${online}…` : nothing ? 'Elegí al menos una cuota' : `Pagar con ${online}`}</button>
          </div>
        </>
      ) : <><div className="pay-total">{total}</div><h2>Cómo pagar</h2><OfflineWays transfer={options.transfer} /></>}
    </>
  );
}

/** Sin deuda. */
export const Settled = ({ title, children }: { title: string; children?: ReactNode }) => (
  <div className="settled stamped" role="status"><div><h2>{title}</h2>{children && <p>{children}</p>}</div><Stamp /></div>
);
