import { type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { WithAccount } from '../features/auth/MemberAccounts';
import { useMember, useMemberQuery } from '../features/auth/MemberContext';
import type { Libreta } from '../features/libreta/libreta';
import { OwedList, YearTable } from '../features/libreta/LibretaView';
import { type Returned, returnedAs } from '../features/payments/checkout';
import { PaymentReturn } from '../features/payments/PaymentReturn';
import { OwnLinks } from '../layouts/MemberLayout/MemberLayout';
import { useTitle } from '../shared/components/layout';
import { ClubLine, Loaded, Money, Section, Stamp } from '../shared/components/ui';
import type { MemberAccount, PaymentOptions, PaymentResult } from '../shared/types/api';
import { pesos } from '../shared/utils/format';

export function MemberHomePage() {
  useTitle('Mis cuotas');
  return <WithAccount>{(account, picker, reload) => <Home key={account.id} account={account} picker={picker} reload={reload} />}</WithAccount>;
}

function Home({ account, picker, reload }: { account: MemberAccount; picker: ReactNode; reload: () => void }) {
  const [params, setParams] = useSearchParams();
  const intent = params.get('volver');
  const returned = returnedAs(params);
  // Volvió sin pagar: no hay nada que contarle.
  if (!intent || returned === 'abandoned') return <Dues account={account} picker={picker} />;
  return <Back account={account} intent={intent} returned={returned} leave={() => { reload(); setParams({}, { replace: true }); }} />;
}

/** La vuelta del medio online: antes que nada, cómo terminó el pago. */
function Back({ account, intent, returned, leave }: { account: MemberAccount; intent: string; returned: Returned; leave: () => void }) {
  const { club } = useMember();
  const navigate = useNavigate();
  const query = useMemberQuery<PaymentResult>(`/me/accounts/${account.id}/checkout/${encodeURIComponent(intent)}`);
  return (
    <div className="page">
      <ClubLine name={club.name} />
      <PaymentReturn result={query.data} error={query.error} returned={returned} reload={query.reload} leave={leave}
        retry={() => void navigate('/socio/pagar')} organizationName={club.name} accountName={account.name}>
        <button type="button" className="wide" onClick={leave}>Ver mis cuotas</button>
      </PaymentReturn>
    </div>
  );
}

function Dues({ account, picker }: { account: MemberAccount; picker: ReactNode }) {
  const { club, clubs, selectClub } = useMember();
  const query = useMemberQuery<Libreta>(`/me/accounts/${account.id}/libreta`);
  const options = useMemberQuery<PaymentOptions>('/me/payment-options');
  const { debtCents, overdueCents, creditCents } = account;
  return (
    <div className="page">
      <ClubLine name={club.name} clubs={clubs} value={club.id} onChange={selectClub} />
      <header><h1>{account.name}</h1><p className="muted" data-testid="people">{account.people.filter((p) => p.status !== 'INACTIVE').map((p) => p.firstName).join(', ')}</p></header>
      {picker}
      <div className={debtCents === 0 ? 'owes stamped' : 'owes'} role="group" aria-label="Deuda">
        <div>
          <p><Money cents={debtCents} big /></p>
          <p>{debtCents === 0 ? 'Al día' : overdueCents === 0 ? 'Todavía no venció' : overdueCents < debtCents ? `${pesos(overdueCents)} ya venció` : 'Vencido'}{creditCents > 0 && `. Pagaste ${pesos(creditCents)} por adelantado: se descuentan de la próxima cuota`}</p>
          {debtCents > 0 && <Link className="button wide" to="/socio/pagar">{options.data && !options.data.paymentMethod?.ready ? 'Cómo pagar' : 'Pagar'}</Link>}
        </div>
        {debtCents === 0 && <Stamp />}
      </div>
      <Loaded query={query}>{(l) => (
        <>
          {debtCents > 0 && <Section title="Qué debés"><OwedList libreta={l} /></Section>}
          <Section title={`Cuotas ${l.year}`}><details open={debtCents === 0 || undefined}><summary>Mes por mes</summary><YearTable libreta={l} /></details></Section>
        </>
      )}</Loaded>
      <OwnLinks />
    </div>
  );
}
