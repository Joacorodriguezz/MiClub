import { Link, useParams } from 'react-router-dom';
import { WithAccount } from '../features/auth/MemberAccounts';
import { useMember, useMemberQuery } from '../features/auth/MemberContext';
import { ReceiptView } from '../features/payments/ReceiptView';
import { Empty, PageHeader } from '../shared/components/layout';
import { Loaded, Notice, Table } from '../shared/components/ui';
import type { Advance, MemberAccount, MemberPayment } from '../shared/types/api';
import { paidThrough, pesos, shortDay, today } from '../shared/utils/format';

const usePayments = (account: MemberAccount) => useMemberQuery<{ payments: MemberPayment[] }>(`/me/accounts/${account.id}/payments`);
/** Día del pago en Argentina. */
const paidOn = (p: MemberPayment) => today(new Date(p.paidAt));

export function MemberReceiptsPage() {
  return (
    <div className="page">
      <PageHeader title="Recibos" />
      <WithAccount>{(account, picker) => <>{picker}<List key={account.id} account={account} /></>}</WithAccount>
    </div>
  );
}

function List({ account }: { account: MemberAccount }) {
  return (
    <Loaded query={usePayments(account)}>
      {({ payments }) => {
        if (payments.length === 0) return <Empty title="Todavía no hay pagos">Cuando pagues una cuota, el recibo aparece acá.</Empty>;
        const sorted = [...payments].sort((x, y) => y.paidAt.localeCompare(x.paidAt));
        return (
          <Table stack caption="Recibos" head={['Pago', 'Medio', { label: 'Importe', money: true }]}>
            {sorted.map((p) => (
              <tr key={p.id} className="row-link">
                <th scope="row" className="name">
                  <Link className="open" to={`/socio/recibos/${p.id}`}><span className="sr">Recibo del </span>{shortDay(paidOn(p))}</Link>
                  <small>{p.reversal ? 'Se devolvió' : p.applied.length > 2 ? `${p.applied.length} cuotas` : p.applied.map((a) => a.concept).join(', ') || 'Por adelantado'}</small>
                </th>
                <td className="under">{paidThrough(p)}</td>
                <td className={p.reversal ? 'num main off' : 'num main'}>{pesos(p.amountCents)}</td>
              </tr>
            ))}
          </Table>
        );
      }}
    </Loaded>
  );
}

export function MemberReceiptPage() {
  return (
    <div className="page">
      <PageHeader title="Recibo" back={{ to: '/socio/recibos', label: 'Recibos' }} />
      <WithAccount>{(account) => <One key={account.id} account={account} />}</WithAccount>
    </div>
  );
}

function One({ account }: { account: MemberAccount }) {
  const { id } = useParams();
  const { club } = useMember();
  const statement = useMemberQuery<{ advances: Advance[] }>(`/me/accounts/${account.id}/statement`);
  return (
    <Loaded query={usePayments(account)}>
      {({ payments }) => {
        const payment = payments.find((p) => p.id === id);
        if (!payment) return <Notice>No encontramos ese recibo.</Notice>;
        return (
          <Loaded query={statement}>
            {({ advances }) => <ReceiptView receipt={{ ...payment, advances: advances.filter((a) => a.paymentId === payment.id), bonuses: [], organizationName: club.name, accountName: account.name }} />}
          </Loaded>
        );
      }}
    </Loaded>
  );
}
