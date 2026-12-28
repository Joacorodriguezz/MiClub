import type { ReactNode } from 'react';
import { Empty } from '../../shared/components/layout';
import { Loaded } from '../../shared/components/ui';
import type { MemberAccount } from '../../shared/types/api';
import { useMember, useMemberQuery } from './MemberContext';

/** Carga las cuentas a cargo de la persona y dibuja la elegida. Con más de una familia, `picker` las ofrece. */
export function WithAccount({ children }: { children: (account: MemberAccount, picker: ReactNode, reload: () => void) => ReactNode }) {
  const { accountId, selectAccount } = useMember();
  const query = useMemberQuery<{ accounts: MemberAccount[] }>('/me/accounts');
  return (
    <Loaded query={query}>
      {({ accounts }) => {
        const account = accounts.find((a) => a.id === accountId) ?? accounts[0];
        if (!account) return <div className="narrow"><Empty title="No hay cuentas para mostrar">Cuando el club te vincule con un socio, vas a ver acá sus cuotas.</Empty></div>;
        const picker = accounts.length > 1 && (
          <label className="field account-pick">
            <span>Familia</span>
            <select value={account.id} onChange={(e) => selectAccount(e.target.value)}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
          </label>
        );
        return children(account, picker, query.reload);
      }}
    </Loaded>
  );
}
