import { Link } from 'react-router-dom';
import { WithAccount } from '../features/auth/MemberAccounts';
import { useMember, useMemberQuery } from '../features/auth/MemberContext';
import { Dues, Settled } from '../features/payments/Dues';
import { Back, useTitle } from '../shared/components/layout';
import { Loaded } from '../shared/components/ui';
import type { MemberAccount, MemberCharge } from '../shared/types/api';

export function MemberPayPage() {
  useTitle('Pagar');
  return (
    <div className="pay-page">
      <header className="band slim"><Back to="/socio" label="Inicio" /><h1>¿Qué querés pagar?</h1></header>
      <WithAccount>{(account) => <Charges key={account.id} account={account} />}</WithAccount>
    </div>
  );
}

function Charges({ account }: { account: MemberAccount }) {
  const { api } = useMember();
  const query = useMemberQuery<{ charges: MemberCharge[] }>(`/me/accounts/${account.id}/charges`);
  return (
    <Loaded query={query}>
      {({ charges }) => {
        const open = charges.filter((c) => c.outstandingCents > 0);
        if (open.length === 0) return <Settled title="No tenés nada pendiente"><Link to="/socio/recibos">Ver los recibos</Link></Settled>;
        return <Dues dues={open} start={async (chargeIds) => {
          const checkout = await api<{ url: string }>(`/me/accounts/${account.id}/checkout`, { method: 'POST', body: { chargeIds } });
          sessionStorage.setItem(`miclub.pagando.${account.id}`, String(account.debtCents));
          return checkout;
        }} />;
      }}
    </Loaded>
  );
}
