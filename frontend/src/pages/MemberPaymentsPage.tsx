import { useMemberQuery } from '../features/auth/MemberContext';
import { Empty } from '../shared/components/layout';
import { Loaded, Money } from '../shared/components/ui';
import type { MemberAccount, MemberPayment } from '../shared/types/api';
import { METHODS, moment } from '../shared/utils/format';
import { useSelectedAccount } from './MemberHomePage';

export function MemberPaymentsPage() {
  const accounts = useMemberQuery<{ accounts: MemberAccount[] }>('/me/accounts');
  return (
    <>
      <h1>Mis pagos</h1>
      <Loaded query={accounts}>{({ accounts: list }) => <Payments accounts={list} />}</Loaded>
    </>
  );
}

function Payments({ accounts }: { accounts: MemberAccount[] }) {
  const { account, choose } = useSelectedAccount(accounts);
  const payments = useMemberQuery<{ payments: MemberPayment[] }>(account ? `/me/accounts/${account.id}/payments` : null);
  if (!account) return <Empty title="No hay cuentas para mostrar" />;
  return (
    <>
      {accounts.length > 1 && (
        <label className="field">
          <span>Cuenta</span>
          <select value={account.id} onChange={(e) => choose(e.target.value)}>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
      )}
      <Loaded query={payments}>
        {({ payments: list }) => list.length === 0 ? <Empty title="Todavía no hay pagos registrados">Cuando pagues una cuota, el comprobante aparece acá.</Empty> : (
          <ul className="rows">
            {list.map((p) => (
              <li key={p.id} className="line">
                <div>
                  <strong>{moment(p.paidAt)}</strong>
                  <small>{METHODS[p.method]}{p.reversal ? ', devuelto' : ''}</small>
                </div>
                <Money cents={p.amountCents} strong />
              </li>
            ))}
          </ul>
        )}
      </Loaded>
    </>
  );
}
