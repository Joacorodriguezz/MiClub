import { useState } from 'react';
import { Link } from 'react-router-dom';
import { PAID_IN_TIME, VoidLateFeeForm } from '../features/accounts/forms';
import { useClubQuery } from '../features/auth/AuthContext';
import { KeepLateFeeForm } from '../features/payments/ReviewForms';
import { Needs, useAccess } from '../features/permissions/AccessContext';
import { Dialog } from '../shared/components/Dialog';
import { Done, Empty, PageHeader } from '../shared/components/layout';
import { Loaded, Money, Table } from '../shared/components/ui';
import type { LateFeeToReview } from '../shared/types/api';
import { pesos, shortDay } from '../shared/utils/format';

export function LateFeesPage() {
  return <Needs permission="finance.view"><LateFees /></Needs>;
}

/** Recargos sobre cuotas que se pagaron en término, pero cuyo pago se cargó después. Los anula una persona, de a uno. */
function LateFees() {
  const { can } = useAccess();
  const query = useClubQuery<{ count: number; items: LateFeeToReview[] }>('/late-fees/review');
  const [voiding, setVoiding] = useState<LateFeeToReview | null>(null);
  const [keeping, setKeeping] = useState<LateFeeToReview | null>(null);
  const [done, setDone] = useState('');
  return (
    <>
      <PageHeader title="Recargos para revisar" back={{ to: '/', label: 'Inicio' }}>
        <p>La cuota se pagó antes de la fecha del recargo, pero el pago se cargó después. Si es así, anulá el recargo. Si corresponde, dejalo.</p>
      </PageHeader>
      <Done>{done}</Done>
      <Loaded query={query}>
        {({ count, items }) => items.length === 0 ? <Empty title="No hay recargos para revisar" /> : (
          <>
            <Table stack caption="Recargos para revisar" head={['Familia', 'Recargo', 'Fecha', { label: 'Ya pagado', money: true }, { label: 'Importe', money: true }, '']}>
              {items.map((f) => (
                <tr key={f.chargeId}>
                  <th scope="row" className="name"><Link to={`/cuentas/${f.accountId}`}>{f.accountName}</Link></th>
                  <td className="under full">{f.concept}</td>
                  <td className="off-phone">{shortDay(f.dueDate)}</td>
                  <td className={f.paidCents > 0 ? 'num under full' : 'num off-phone'}><span className="unit">Ya pagó </span>{pesos(f.paidCents)}</td>
                  <td className="num main"><Money cents={f.amountCents} strong /></td>
                  <td className="act">{can('payments.void') && <>
                    <button type="button" className="link" onClick={() => { setDone(''); setVoiding(f); }}>Anular<span className="sr"> el recargo de {f.accountName}</span></button>
                    <button type="button" className="link" onClick={() => { setDone(''); setKeeping(f); }}>Dejar<span className="sr"> el recargo de {f.accountName}</span></button>
                  </>}</td>
                </tr>
              ))}
            </Table>
            {count > items.length && <p>Son {count.toLocaleString('es-AR')}. Acá están los {items.length} más viejos: los demás aparecen a medida que los resolvés.</p>}
            {!can('payments.void') && <p>Para resolverlos hace falta el permiso «Anular pagos y cargos». Lo asigna el dueño del club.</p>}
          </>
        )}
      </Loaded>
      {keeping && (
        <Dialog title={`Dejar el recargo de ${keeping.accountName}`} onClose={() => setKeeping(null)}>
          <KeepLateFeeForm fee={keeping} saved={(text) => { setKeeping(null); setDone(text); query.reload(); }} />
        </Dialog>
      )}
      {voiding && (
        <Dialog title={`Anular el recargo de ${voiding.accountName}`} onClose={() => setVoiding(null)}>
          <VoidLateFeeForm fee={voiding} reason={PAID_IN_TIME} saved={(text) => { setVoiding(null); setDone(text); query.reload(); }} />
        </Dialog>
      )}
    </>
  );
}
