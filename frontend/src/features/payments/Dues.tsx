import { useState, type ReactNode } from 'react';
import { CheckIcon } from '../../shared/components/icons';
import { Money, Notice } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import { shortDay } from '../../shared/utils/format';

interface Due { id: string; concept: string; dueDate: string; overdue: boolean; outstandingCents: number; status?: string }

/** Elegir cuotas y pagarlas. La misma pieza para el link de WhatsApp y para la cuenta del socio. */
export function Dues({ dues, start, unavailable }: { dues: Due[]; start: (chargeIds: string[]) => Promise<{ url: string }>; unavailable?: ReactNode }) {
  // Se guarda lo que se saca: así todo arranca elegido, también una cuota que aparece después.
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const { run, busy, error } = useAction();
  const chosen = dues.filter((c) => !skipped.has(c.id));
  const text = (c: Due) => (
    <span><b>{c.concept}</b><small>{c.overdue ? 'Venció' : 'Vence'} el {shortDay(c.dueDate)}{c.status === 'PARTIAL' && '. Ya pagaste una parte'}</small></span>
  );
  return (
    <>
      <ul className="dues">
        {dues.map((c) => (
          <li key={c.id}>
            {unavailable ? <div className="due plain">{text(c)}<Money cents={c.outstandingCents} /></div> : (
              <label className="due check">
                <input type="checkbox" checked={!skipped.has(c.id)} disabled={busy} onChange={() => {
                  const next = new Set(skipped);
                  if (!next.delete(c.id)) next.add(c.id);
                  setSkipped(next);
                }} />
                <span className="box"><CheckIcon size={18} /></span>{text(c)}<Money cents={c.outstandingCents} />
              </label>
            )}
          </li>
        ))}
      </ul>
      <div className="pay-foot">
        <p role="status"><span>Total</span><Money cents={chosen.reduce((sum, c) => sum + c.outstandingCents, 0)} big /></p>
        <Notice>{error}</Notice>
        {unavailable ?? (
          <>
            <button type="button" className="wide" disabled={busy || chosen.length === 0} onClick={() => void run(async () => {
              window.location.assign((await start(chosen.map((c) => c.id))).url);
            })}>{busy ? 'Abriendo Mercado Pago…' : chosen.length === 0 ? 'Elegí al menos una cuota' : 'Pagar con Mercado Pago'}</button>
            <small>La plata va directo a la cuenta del club.</small>
          </>
        )}
      </div>
    </>
  );
}

/** Sin deuda, o recién pagado. */
export const Settled = ({ title, children }: { title: string; children?: ReactNode }) => (
  <div className="settled" role="status"><i className="stamp fresh" aria-hidden="true"><CheckIcon size={34} /></i><h2>{title}</h2>{children && <p>{children}</p>}</div>
);
