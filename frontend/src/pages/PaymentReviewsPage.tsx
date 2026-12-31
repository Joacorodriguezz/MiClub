import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useClubQuery } from '../features/auth/AuthContext';
import { advancedLabel } from '../features/payments/advances';
import { ReleaseForm, ResolveForm, whyAdvance } from '../features/payments/ReviewForms';
import { Needs, useAccess } from '../features/permissions/AccessContext';
import { Dialog } from '../shared/components/Dialog';
import { Done, Empty, PageHeader } from '../shared/components/layout';
import { Loaded, Money, Section, Table } from '../shared/components/ui';
import type { PaymentReviews } from '../shared/types/api';
import { pesos, shortDay } from '../shared/utils/format';

type Excess = PaymentReviews['excess'][number];
type Pending = PaymentReviews['advances'][number];

export function PaymentReviewsPage() {
  return <Needs permission="finance.view"><Reviews /></Needs>;
}

/** Qué pasó con el pago: puede sobrar, faltar y haberse devuelto una parte. */
const facts = (r: Excess) => [
  r.excessCents > 0 && `Sobran ${pesos(r.excessCents)}`,
  r.shortCents > 0 && `Faltaron ${pesos(r.shortCents)} para las cuotas que quiso adelantar`,
  r.refundedCents > 0 && `Se devolvieron ${pesos(r.refundedCents)}`,
].filter(Boolean).join('. ');

function Reviews() {
  const { can } = useAccess();
  const query = useClubQuery<PaymentReviews>('/payments/review');
  const [resolving, setResolving] = useState<Excess | null>(null);
  const [releasing, setReleasing] = useState<Pending | null>(null);
  const [done, setDone] = useState('');
  const act = can('payments.record');
  const finish = (text: string) => { setResolving(null); setReleasing(null); setDone(text); query.reload(); };
  return (
    <>
      <PageHeader title="Pagos para revisar" back={{ to: '/', label: 'Inicio' }}><p>Pagos que no coinciden con lo que se debía. Alguien tiene que mirar qué hacer.</p></PageHeader>
      <Done>{done}</Done>
      <Loaded query={query}>
        {({ excess, advances }) => excess.length + advances.length === 0 ? <Empty title="No hay pagos para revisar" /> : (
          <>
            {excess.length > 0 && (
              <Section title="Sobró, faltó o se devolvió">
                <Table stack caption="Pagos con diferencias" head={['Familia', 'Qué pasó', 'Fecha', { label: 'Pagó', money: true }, '']}>
                  {excess.map((r) => (
                    <tr key={r.paymentId}>
                      <th scope="row" className="name"><Link to={`/cuentas/${r.accountId}`}>{r.accountName}</Link></th>
                      <td className="under full">{facts(r)}</td>
                      <td className="under full"><span className="unit">Pagó el </span>{shortDay(r.paidAt)}</td>
                      <td className="num main"><Money cents={r.amountCents} strong /></td>
                      <td className="act">{act && <button type="button" className="link" onClick={() => { setDone(''); setResolving(r); }}>Marcar como revisado<span className="sr"> el pago de {r.accountName}</span></button>}</td>
                    </tr>
                  ))}
                </Table>
              </Section>
            )}
            {advances.length > 0 && (
              <Section title="Adelantos que no se usaron">
                <Table stack caption="Adelantos que no se usaron" head={['Familia', 'Cuota', 'Qué pasó', { label: 'Sobra', money: true }, '']}>
                  {advances.map((a) => {
                    const { month, fee } = advancedLabel(a);
                    return (
                      <tr key={a.id}>
                        <th scope="row" className="name"><Link to={`/cuentas/${a.accountId}`}>{a.accountName}</Link></th>
                        <td className="under full">{[month, fee].filter(Boolean).join(', ')}</td>
                        <td className="under full">{whyAdvance(a)}</td>
                        <td className="num main"><Money cents={a.heldCents} strong /></td>
                        <td className="act">{act && <button type="button" className="link" onClick={() => { setDone(''); setReleasing(a); }}>Liberar<span className="sr"> lo que sobra de {a.accountName}</span></button>}</td>
                      </tr>
                    );
                  })}
                </Table>
              </Section>
            )}
            {!act && <p>Para resolverlos hace falta el permiso «Cargar pagos». Lo asigna el dueño del club.</p>}
          </>
        )}
      </Loaded>
      {resolving && <Dialog title={`Pago de ${resolving.accountName}`} onClose={() => setResolving(null)}><ResolveForm review={resolving} saved={finish} /></Dialog>}
      {releasing && <Dialog title={`Adelanto de ${releasing.accountName}`} onClose={() => setReleasing(null)}><ReleaseForm accountId={releasing.accountId} advance={releasing} saved={finish} /></Dialog>}
    </>
  );
}
