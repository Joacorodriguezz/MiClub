import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { request } from '../shared/api/client';
import { Crest, Loaded, Money, Notice } from '../shared/components/ui';
import { useClubColor } from '../shared/hooks/useClubColor';
import { useAction, useQuery } from '../shared/hooks/useQuery';
import type { PublicStatement } from '../shared/types/api';
import { day, shortMonth } from '../shared/utils/format';

/** Lo que abre el socio desde WhatsApp. Sin cuenta y sin el código de administración. */
export function PayPage() {
  const { token = '' } = useParams();
  const [params] = useSearchParams();
  const path = `/public/pay/${encodeURIComponent(token)}`;
  const returning = params.get('volver');
  const statementPath = returning ? `${path}?pago=${encodeURIComponent(returning)}` : path;
  const query = useQuery(statementPath, async (signal) => (await (await request(statementPath, { signal })).json()) as PublicStatement);
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const { run, busy, error } = useAction();
  // Recién vuelto de Mercado Pago, el pago puede tardar en acreditarse: se espera sin ofrecer pagar de nuevo.
  const [gaveUp, setGaveUp] = useState(false);
  const paid = query.data?.paymentStatus === 'PAID';
  const waiting = returning !== null && !gaveUp && !paid;
  const { reload } = query;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(reload, 5000);
    return () => clearInterval(timer);
  }, [waiting, reload]);
  const club = query.data?.organizationName;
  useClubColor(query.data?.organizationColor);
  useEffect(() => { if (club) document.title = `Pagar a ${club}`; }, [club]);
  return (
    <main className="pay">
      {club && <header className="pay-club"><Crest name={club} size={40} /><p>{club}</p></header>}
      <Loaded query={query}>
        {(s) => {
          const chosen = s.charges.filter((c) => !skipped.has(c.id));
          const total = chosen.reduce((acc, c) => acc + c.outstandingCents, 0);
          if (s.charges.length === 0) {
            return (
              <>
                <h1>{s.accountName}</h1>
                <div className="pay-done" role="status">
                  <span className="stamp">Al día</span>
                  <p><strong>No tenés nada pendiente. ¡Gracias!</strong></p>
                </div>
              </>
            );
          }
          if (waiting) {
            return (
              <>
                <h1>Estamos confirmando tu pago</h1>
                <Notice kind="info">Mercado Pago nos avisa cuando se acredita. Esta página se actualiza sola; también podés cerrarla.</Notice>
                <p>Pendiente por ahora: <Money cents={s.debtCents} strong /></p>
                <div className="row"><button type="button" className="secondary" onClick={() => setGaveUp(true)}>No llegué a pagar</button></div>
              </>
            );
          }
          return (
            <>
              <h1>{s.accountName}</h1>
              {paid && <div className="pay-done" role="status"><span className="stamp">Pagado</span><p><strong>Recibimos tu pago. ¡Gracias!</strong> Abajo está lo que todavía queda pendiente.</p></div>}
              <p className="muted">{!s.canPayOnline || s.charges.length === 1 ? 'Esto es lo que tenés pendiente.' : 'Elegí qué cuotas querés pagar ahora.'}</p>
              <ul className="coupons">
                {s.charges.map((c) => {
                  const month = Number(c.dueDate.slice(5, 7));
                  return (
                    <li key={c.id}>
                      <label className={skipped.has(c.id) ? 'ticket coupon off' : 'ticket coupon'}>
                        <span className={`stub ${c.overdue ? 'bad' : 'wait'}`}>
                          {s.canPayOnline ? <input type="checkbox" checked={!skipped.has(c.id)} disabled={busy} onChange={() => {
                            const next = new Set(skipped);
                            if (!next.delete(c.id)) next.add(c.id);
                            setSkipped(next);
                          }} /> : null}
                          <span>{shortMonth(month)}</span>
                        </span>
                        <span className="ticket-body">
                          <span><strong>{c.concept}</strong><small>{c.overdue ? 'Venció' : 'Vence'} el {day(c.dueDate)}</small></span>
                          <Money cents={c.outstandingCents} />
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              <div className="pay-total">
                <p><strong>Total</strong><Money cents={total} big /></p>
                <Notice>{error}</Notice>
                {s.canPayOnline ? (
                  <>
                    <button type="button" className="wide" disabled={busy || chosen.length === 0} onClick={() => void run(async () => {
                      const response = await request(`${path}/checkout`, { method: 'POST', body: { chargeIds: chosen.map((c) => c.id) } });
                      window.location.assign(((await response.json()) as { url: string }).url);
                    })}>{busy ? 'Abriendo Mercado Pago…' : chosen.length === 0 ? 'Elegí al menos una cuota' : 'Pagar con Mercado Pago'}</button>
                    <small>Pagás en el sitio de Mercado Pago y la plata va directo a la cuenta del club.</small>
                  </>
                ) : <Notice kind="info">El club no está cobrando online por ahora. Consultá cómo pagar en la sede.</Notice>}
              </div>
            </>
          );
        }}
      </Loaded>
    </main>
  );
}
