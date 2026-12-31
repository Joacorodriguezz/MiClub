import { useEffect, type ReactNode } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { returnedAs } from '../features/payments/checkout';
import { Advanced } from '../features/payments/AdvancePicker';
import { fromPublic } from '../features/payments/advances';
import { Dues, Settled } from '../features/payments/Dues';
import { PaymentReturn } from '../features/payments/PaymentReturn';
import { request } from '../shared/api/client';
import { ClubLine, Loaded } from '../shared/components/ui';
import { useClubColor } from '../shared/hooks/useClubColor';
import { useQuery } from '../shared/hooks/useQuery';
import type { PublicStatement } from '../shared/types/api';

/** Lo que abre el socio desde WhatsApp. Sin cuenta y sin el código de administración. */
export function PayPage() {
  const { token = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const path = `/public/pay/${encodeURIComponent(token)}`;
  const returning = params.get('volver');
  const statementPath = returning ? `${path}?pago=${encodeURIComponent(returning)}` : path;
  const query = useQuery(statementPath, async (signal) => (await (await request(statementPath, { signal })).json()) as PublicStatement);
  const returned = returnedAs(params);
  const back = () => setParams({}, { replace: true });
  const club = query.data?.organizationName;
  useClubColor(query.data?.organizationColor, query.data?.organizationSecondaryColor);
  useEffect(() => { if (club) document.title = `Pagar a ${club}`; }, [club]);

  function content(s: PublicStatement): ReactNode {
    // Un pago que no es de este link no se informa: se muestra lo que se debe.
    if (s.paymentStatus !== null && (s.paymentStatus !== 'PENDING' || returned !== 'abandoned')) {
      return (
        <PaymentReturn result={{ status: s.paymentStatus, receipt: s.receipt }} returned={returned} reload={query.reload} retry={back} leave={back}
          organizationName={s.organizationName} accountName={s.accountName}>
          {s.charges.length > 0 && <button type="button" className="secondary wide" onClick={back}>Ver lo que falta pagar</button>}
        </PaymentReturn>
      );
    }
    return (
      <>
        <h1>{s.accountName}</h1>
        {s.charges.length === 0 && <Settled title="No tenés nada pendiente">¡Gracias!</Settled>}
        <Dues dues={s.charges.map(({ personId, personName, ...c }) => ({ ...c, person: personId && personName ? { id: personId, name: personName } : null }))} options={s}
          advance={{ items: fromPublic(s), frozen: s.advancePriceFrozen }}
          start={async (chargeIds, months) => (await (await request(`${path}/checkout`, { method: 'POST', body: { chargeIds, ...(months.size > 0 && { advance: [...months] }) } })).json()) as { url: string }}><Advanced advances={s.advances} /></Dues>
      </>
    );
  }
  return (
    <main className="pay-page">
      {club && <ClubLine name={club} />}
      <Loaded query={query}>{content}</Loaded>
    </main>
  );
}
