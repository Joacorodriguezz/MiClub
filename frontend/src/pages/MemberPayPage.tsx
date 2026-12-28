import { Link } from 'react-router-dom';
import { WithAccount } from '../features/auth/MemberAccounts';
import { useMember, useMemberQuery } from '../features/auth/MemberContext';
import { Dues, Settled } from '../features/payments/Dues';
import { Back, useTitle } from '../shared/components/layout';
import { Loaded } from '../shared/components/ui';
import type { MemberAccount, MemberCharge, PaymentOptions } from '../shared/types/api';

export function MemberPayPage() {
  useTitle('Pagar');
  return (
    <div className="pay-page">
      <Back to="/socio" label="Inicio" />
      <h1>Pagar</h1>
      <WithAccount>{(account) => <Charges key={account.id} account={account} />}</WithAccount>
    </div>
  );
}

function Charges({ account }: { account: MemberAccount }) {
  const { api, selectAccount } = useMember();
  const query = useMemberQuery<{ charges: MemberCharge[] }>(`/me/accounts/${account.id}/charges`);
  const options = useMemberQuery<PaymentOptions>('/me/payment-options');
  return (
    <Loaded query={query}>
      {({ charges }) => {
        const open = charges.filter((c) => c.outstandingCents > 0);
        if (open.length === 0) return <Settled title="No tenés nada pendiente"><Link to="/socio/recibos">Ver los recibos</Link></Settled>;
        const names = new Map(account.people.map((p) => [p.id, p.firstName]));
        const dues = open.map((c) => ({ ...c, person: c.personId ? { id: c.personId, name: names.get(c.personId) ?? 'Otro integrante' } : null }));
        return (
          <Loaded query={options}>
            {(o) => <Dues dues={dues} options={o} start={(chargeIds) => {
              // Al volver, la pantalla tiene que ser la de esta familia.
              selectAccount(account.id);
              return api<{ url: string }>(`/me/accounts/${account.id}/checkout`, { method: 'POST', body: { chargeIds } });
            }} />}
          </Loaded>
        );
      }}
    </Loaded>
  );
}
