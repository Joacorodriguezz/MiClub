import { Link } from 'react-router-dom';
import { WithAccount } from '../features/auth/MemberAccounts';
import { useMember, useMemberQuery } from '../features/auth/MemberContext';
import { Advanced, AdvanceUnavailable } from '../features/payments/AdvancePicker';
import { fromOptions, slotsOf } from '../features/payments/advances';
import { Dues, Settled } from '../features/payments/Dues';
import { Back, useTitle } from '../shared/components/layout';
import { Loaded } from '../shared/components/ui';
import type { Advance, AdvanceOptions, MemberAccount, MemberCharge, PaymentOptions } from '../shared/types/api';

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
  const query = useMemberQuery<{ charges: MemberCharge[]; advances: Advance[] }>(`/me/accounts/${account.id}/statement`);
  const options = useMemberQuery<PaymentOptions>('/me/payment-options');
  // Llega aparte: si tarda o falla, igual se puede pagar lo que se debe.
  const months = useMemberQuery<AdvanceOptions>(options.data?.paymentMethod?.ready ? `/me/accounts/${account.id}/advance-options` : null);
  const advance = months.data;
  return (
    <Loaded query={query}>
      {({ charges, advances }) => {
        const open = charges.filter((c) => c.outstandingCents > 0);
        const names = new Map(account.people.map((p) => [p.id, p.firstName]));
        const dues = open.map((c) => ({ ...c, person: c.personId ? { id: c.personId, name: names.get(c.personId) ?? 'Otro integrante' } : null }));
        return (
          <>
          {open.length === 0 && <Settled title="No tenés nada pendiente"><Link to="/socio/recibos">Ver los recibos</Link></Settled>}
          <Loaded query={options}>
            {(o) => <Dues dues={dues} options={o} advance={advance ? { items: fromOptions(advance), frozen: advance.priceFrozen } : undefined} start={(chargeIds, chosen) => {
              // Al volver, la pantalla tiene que ser la de esta familia.
              selectAccount(account.id);
              return api<{ url: string }>(`/me/accounts/${account.id}/checkout`, { method: 'POST', body: { chargeIds, ...(advance && chosen.size > 0 && { advance: slotsOf(advance, chosen) }) } });
            }}><AdvanceUnavailable query={months} /><Advanced advances={advances} /></Dues>}
          </Loaded>
          </>
        );
      }}
    </Loaded>
  );
}
