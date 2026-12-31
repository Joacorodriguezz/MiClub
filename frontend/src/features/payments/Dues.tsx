import { useState, type ReactNode } from 'react';
import { CheckIcon } from '../../shared/components/icons';
import { Money, Notice, Stamp } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import type { Payable, PaymentOptions } from '../../shared/types/api';
import { shortDay } from '../../shared/utils/format';
import { byPerson, payableLabel } from './checkout';
import { OfflineWays } from './OfflineWays';

/**
 * Elegir cuotas y pagarlas. La misma pieza para el link de WhatsApp y para la cuenta del socio. Todo arranca elegido:
 * pagar lo que se debe es un solo toque. Sin medio online, dice cómo pagar en el club o por transferencia.
 */
export function Dues({ dues, options, start }: { dues: Payable[]; options: PaymentOptions; start: (chargeIds: string[]) => Promise<{ url: string }> }) {
  // Se guarda lo que se saca: así una cuota que aparece después también queda elegida.
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const { run, busy, error } = useAction();
  const online = options.paymentMethod?.ready ? options.paymentMethod.name : null;
  const chosen = online !== null ? dues.filter((c) => !skipped.has(c.id)) : dues;
  const groups = byPerson(dues);
  const row = (c: Payable): ReactNode => (
    <>
      <span>{payableLabel(c.concept, c.person?.name ?? null)}<small>{c.overdue ? 'Venció' : 'Vence'} el {shortDay(c.dueDate)}{c.status === 'PARTIAL' && '. Ya pagaste una parte'}</small></span>
      <Money cents={c.outstandingCents} />
    </>
  );
  const total = <p role="status"><span>Total</span><Money cents={chosen.reduce((sum, c) => sum + c.outstandingCents, 0)} big /></p>;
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
                    }} />
                    <span className="box"><CheckIcon size={14} /></span>{row(c)}
                  </label>
                ) : <div className="due plain">{row(c)}</div>}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {online !== null ? (
        <>
          <details className="other-ways"><summary>Pagar de otra forma</summary><OfflineWays transfer={options.transfer} /></details>
          <div className="pay-foot">
            {total}
            <Notice>{error}</Notice>
            <button type="button" className="wide" disabled={busy || chosen.length === 0} onClick={() => void run(async () => {
              window.location.assign((await start(chosen.map((c) => c.id))).url);
            })}>{busy ? `Abriendo ${online}…` : chosen.length === 0 ? 'Elegí al menos una cuota' : `Pagar con ${online}`}</button>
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
