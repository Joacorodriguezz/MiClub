import { useParams } from 'react-router-dom';
import { useClubQuery } from '../features/auth/AuthContext';
import { ReceiptView } from '../features/payments/ReceiptView';
import { PageHeader } from '../shared/components/layout';
import { Loaded } from '../shared/components/ui';
import type { Receipt } from '../shared/types/api';

export function ReceiptPage() {
  const { id = '' } = useParams();
  const query = useClubQuery<Receipt>(`/payments/${id}/receipt`);
  return (
    <>
      <PageHeader title="Recibo" back={query.data ? { to: `/cuentas/${query.data.accountId}`, label: query.data.accountName } : { to: '/cuentas', label: 'Socios' }} />
      <Loaded query={query}>{(r) => <ReceiptView receipt={r} />}</Loaded>
    </>
  );
}
