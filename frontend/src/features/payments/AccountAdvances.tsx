import { useState } from 'react';
import { Dialog } from '../../shared/components/Dialog';
import { Money, Seal, Section, Table } from '../../shared/components/ui';
import type { Advance } from '../../shared/types/api';
import { useAccess } from '../permissions/AccessContext';
import { advancedLabel, waiting } from './advances';
import { ReleaseForm, whyAdvance } from './ReviewForms';

/** Las cuotas que la familia pagó antes de tiempo, y lo que hay que decidir sobre ellas. */
export function AccountAdvances({ accountId, advances, saved }: { accountId: string; advances: readonly Advance[]; saved: (message: string) => void }) {
  const { can } = useAccess();
  const [releasing, setReleasing] = useState<Advance | null>(null);
  const rows = waiting(advances);
  if (rows.length === 0) return null;
  return (
    <Section title="Cuotas adelantadas">
      <Table stack caption="Cuotas adelantadas" head={['Mes', 'Cuota', 'Qué pasa', { label: 'Adelantó', money: true }, '']}>
        {rows.map((a) => {
          const { month, fee } = advancedLabel(a);
          const pending = a.status === 'PENDING';
          return (
            <tr key={a.id}>
              <th scope="row" className="name">{month}</th>
              <td className="under full">{fee || 'De la familia'}</td>
              <td className="under full">{pending ? <><Seal /> Pagada. {a.priceFrozen ? 'Si sube, no paga la diferencia' : 'Si sube, paga la diferencia'}</> : whyAdvance(a)}</td>
              <td className="num main"><Money cents={a.heldCents} /></td>
              <td className="act">{!pending && can('payments.record') && <button type="button" className="link" onClick={() => setReleasing(a)}>Liberar<span className="sr"> lo de {month}</span></button>}</td>
            </tr>
          );
        })}
      </Table>
      {releasing && <Dialog title="Liberar un adelanto" onClose={() => setReleasing(null)}><ReleaseForm accountId={accountId} advance={releasing} saved={(text) => { setReleasing(null); saved(text); }} /></Dialog>}
    </Section>
  );
}
