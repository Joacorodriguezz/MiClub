import { useEffect, useState, type ReactNode } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { Dues, Settled } from '../features/payments/Dues';
import { request } from '../shared/api/client';
import { ClubLine, Loaded, Money, Notice } from '../shared/components/ui';
import { useClubColor } from '../shared/hooks/useClubColor';
import { useQuery } from '../shared/hooks/useQuery';
import type { PublicStatement } from '../shared/types/api';

/** Lo que abre el socio desde WhatsApp. Sin cuenta y sin el código de administración. */
export function PayPage() {
  const { token = '' } = useParams();
  const [params] = useSearchParams();
  const path = `/public/pay/${encodeURIComponent(token)}`;
  const returning = params.get('volver');
  const statementPath = returning ? `${path}?pago=${encodeURIComponent(returning)}` : path;
  const query = useQuery(statementPath, async (signal) => (await (await request(statementPath, { signal })).json()) as PublicStatement);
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
  useClubColor(query.data?.organizationColor, query.data?.organizationSecondaryColor);
  useEffect(() => { if (club) document.title = `Pagar a ${club}`; }, [club]);

  function content(s: PublicStatement): ReactNode {
    if (s.charges.length === 0) return <><h1>{s.accountName}</h1><Settled title={paid ? 'Recibimos tu pago' : 'No tenés nada pendiente'}>¡Gracias!</Settled></>;
    if (waiting) {
      return (
        <>
          <h1>Estamos confirmando tu pago</h1>
          <Notice kind="info">Mercado Pago nos avisa cuando se acredita. Esta página se actualiza sola; también podés cerrarla.</Notice>
          <p>Pendiente por ahora: <Money cents={s.debtCents} strong /></p>
          <p><button type="button" className="secondary" onClick={() => setGaveUp(true)}>No llegué a pagar</button></p>
        </>
      );
    }
    return (
      <>
        <h1>{s.accountName}</h1>
        {paid && <Notice kind="ok">Recibimos tu pago. ¡Gracias! Abajo está lo que todavía queda pendiente.</Notice>}
        <p>{!s.canPayOnline || s.charges.length === 1 ? 'Esto es lo que tenés pendiente.' : 'Elegí qué querés pagar ahora.'}</p>
        <Dues dues={s.charges} unavailable={s.canPayOnline ? undefined : <Notice kind="info">El club no está cobrando online por ahora. Consultá cómo pagar en la sede.</Notice>}
          start={async (chargeIds) => (await (await request(`${path}/checkout`, { method: 'POST', body: { chargeIds } })).json()) as { url: string }} />
      </>
    );
  }
  return (
    <main className="pay-page">
      {club && <header className="band"><ClubLine name={club} /></header>}
      <Loaded query={query}>{content}</Loaded>
    </main>
  );
}
