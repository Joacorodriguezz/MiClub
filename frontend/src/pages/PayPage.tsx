import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { request } from '../shared/api/client';
import { Loaded, Money, Notice } from '../shared/components/ui';
import { useAction, useQuery } from '../shared/hooks/useQuery';
import type { PublicStatement } from '../shared/types/api';
import { day } from '../shared/utils/format';

/** Lo que abre el socio desde WhatsApp. Sin cuenta y sin el código de administración. */
export function PayPage() {
  const { token = '' } = useParams();
  const [params] = useSearchParams();
  const path = `/public/pay/${encodeURIComponent(token)}`;
  const query = useQuery(path, async (signal) => (await (await request(path, { signal })).json()) as PublicStatement);
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const { run, busy, error } = useAction();
  // Recién vuelto de Mercado Pago, el pago puede tardar en acreditarse: se espera sin ofrecer pagar de nuevo.
  const [waiting, setWaiting] = useState(params.has('volver'));
  const { reload } = query;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(reload, 5000);
    return () => clearInterval(timer);
  }, [waiting, reload]);
  return (
    <main className="narrow">
      <Loaded query={query}>
        {(s) => {
          const chosen = s.charges.filter((c) => !skipped.has(c.id));
          const total = chosen.reduce((acc, c) => acc + c.outstandingCents, 0);
          return (
            <>
              <p className="muted">{s.organizationName}</p>
              <h1>{s.accountName}</h1>
              {waiting && s.charges.length > 0 ? (
                <>
                  <Notice kind="info">Estamos esperando que Mercado Pago confirme tu pago. Esta página se actualiza sola; también podés cerrarla.</Notice>
                  <p>Pendiente por ahora: <Money cents={s.debtCents} /></p>
                  <button type="button" className="secondary" onClick={() => setWaiting(false)}>No llegué a pagar</button>
                </>
              ) : s.charges.length === 0 ? <Notice kind="ok">No tenés nada pendiente. ¡Gracias!</Notice> : (
                <>
                  <ul className="list">
                    {s.charges.map((c) => (
                      <li key={c.id}>
                        <label className="choice">
                          <input type="checkbox" checked={!skipped.has(c.id)} disabled={!s.canPayOnline || busy} onChange={() => {
                            const next = new Set(skipped);
                            if (!next.delete(c.id)) next.add(c.id);
                            setSkipped(next);
                          }} />
                          <span>{c.concept}<small>{c.overdue ? 'Venció' : 'Vence'} el {day(c.dueDate)}</small></span>
                          <Money cents={c.outstandingCents} />
                        </label>
                      </li>
                    ))}
                  </ul>
                  <p className="total"><span>Total</span><Money cents={total} strong /></p>
                  <Notice>{error}</Notice>
                  {s.canPayOnline ? (
                    <button type="button" className="wide" disabled={busy || chosen.length === 0} onClick={() => void run(async () => {
                      const response = await request(`${path}/checkout`, { method: 'POST', body: { chargeIds: chosen.map((c) => c.id) } });
                      window.location.assign(((await response.json()) as { url: string }).url);
                    })}>{busy ? 'Abriendo Mercado Pago…' : 'Pagar con Mercado Pago'}</button>
                  ) : <Notice kind="info">El club no está cobrando online por ahora. Consultá cómo pagar en la sede.</Notice>}
                </>
              )}
            </>
          );
        }}
      </Loaded>
    </main>
  );
}
