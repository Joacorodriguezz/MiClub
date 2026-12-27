import { Fragment } from 'react';
import { Link, useParams } from 'react-router-dom';
import { WithAccount } from '../features/auth/MemberAccounts';
import { useMember, useMemberQuery } from '../features/auth/MemberContext';
import { ReceiptView } from '../features/payments/ReceiptView';
import { Empty, PageHeader } from '../shared/components/layout';
import { Loaded, Money, Notice } from '../shared/components/ui';
import type { MemberAccount, MemberPayment } from '../shared/types/api';
import { capital, METHODS, periodName, today } from '../shared/utils/format';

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
        const sorted = [...payments].sort((a, b) => b.paidAt.localeCompare(a.paidAt));
        return (
          <div className="receipts">
            {[...new Set(sorted.map((p) => paidOn(p).slice(0, 7)))].map((month) => (
              <Fragment key={month}>
                <h2>{capital(periodName({ year: Number(month.slice(0, 4)), month: Number(month.slice(5)) }))}</h2>
                <ul>
                  {sorted.filter((p) => paidOn(p).startsWith(month)).map((p) => (
                    <li key={p.id} className={p.reversal ? 'reverted' : undefined}>
                      <i className={p.reversal ? 'stamp outline' : 'stamp'} aria-hidden="true">{Number(paidOn(p).slice(8))}</i>
                      <div>
                        <b><Money cents={p.amountCents} /></b>
                        <small>{p.reversal ? 'Se devolvió' : p.applied.length > 2 ? `${p.applied.length} cuotas` : p.applied.map((a) => a.concept).join(', ') || 'A favor'}</small>
                        <small>{METHODS[p.method]}</small>
                      </div>
                      <Link to={`/socio/recibos/${p.id}`} aria-label={`Ver el recibo del ${Number(paidOn(p).slice(8))} de ${periodName({ year: Number(month.slice(0, 4)), month: Number(month.slice(5)) })}`}>Ver</Link>
                    </li>
                  ))}
                </ul>
              </Fragment>
            ))}
          </div>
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
  return (
    <Loaded query={usePayments(account)}>
      {({ payments }) => {
        const payment = payments.find((p) => p.id === id);
        return payment ? <ReceiptView receipt={{ ...payment, organizationName: club.name, accountName: account.name }} /> : <Notice>No encontramos ese recibo.</Notice>;
      }}
    </Loaded>
  );
}
