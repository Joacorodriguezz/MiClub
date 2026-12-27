import { useEffect, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { WithAccount } from '../features/auth/MemberAccounts';
import { useMember, useMemberQuery } from '../features/auth/MemberContext';
import type { Libreta } from '../features/libreta/libreta';
import { OwedList, YearTable } from '../features/libreta/LibretaView';
import { OwnLinks } from '../layouts/MemberLayout/MemberLayout';
import { useTitle } from '../shared/components/layout';
import { ClubLine, Loaded, Money, Notice, Section } from '../shared/components/ui';
import type { MemberAccount } from '../shared/types/api';
import { pesos } from '../shared/utils/format';

export function MemberHomePage() {
  useTitle('Mis cuotas');
  return <WithAccount>{(account, picker, reload) => <Home key={account.id} account={account} picker={picker} reload={reload} />}</WithAccount>;
}

const POLL_MS = 5000;
const POLLS = 24;

function Home({ account, picker, reload }: { account: MemberAccount; picker: ReactNode; reload: () => void }) {
  const { club, clubs, selectClub } = useMember();
  const query = useMemberQuery<Libreta>(`/me/accounts/${account.id}/libreta`);
  const [params, setParams] = useSearchParams();
  const returning = params.get('volver') !== null;
  // Lo que se debía al salir a pagar: si ahora es menos, el pago ya entró.
  const [startedWith] = useState(() => Number(sessionStorage.getItem(`miclub.pagando.${account.id}`)) || account.debtCents);
  const paid = returning && account.debtCents < startedWith;
  const refresh = query.reload;
  // Recién vuelto de Mercado Pago, el pago puede tardar en acreditarse: se vuelve a preguntar por dos minutos.
  useEffect(() => {
    if (!returning || paid) return;
    let left = POLLS;
    const timer = setInterval(() => {
      if (left-- <= 0) return clearInterval(timer);
      reload();
      refresh();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [returning, paid, reload, refresh]);

  const { debtCents, overdueCents, creditCents } = account;
  return (
    <div className="page">
      <ClubLine name={club.name} clubs={clubs} value={club.id} onChange={selectClub} />
      <header><h1>{account.name}</h1><p className="muted" data-testid="people">{account.people.filter((p) => p.status !== 'INACTIVE').map((p) => p.firstName).join(', ')}</p></header>
      {picker}
      <div className="owes" role="group" aria-label="Deuda">
        <p><Money cents={debtCents} big /></p>
        <p>{debtCents === 0 ? 'Al día' : overdueCents === 0 ? 'Todavía no venció' : overdueCents < debtCents ? `${pesos(overdueCents)} ya venció` : 'Vencido'}{creditCents > 0 && `. Pagaste ${pesos(creditCents)} por adelantado: se descuentan de la próxima cuota`}</p>
        {debtCents > 0 && <Link className="button wide" to="/socio/pagar">Pagar</Link>}
      </div>
      {returning && (paid
        ? <Notice kind="ok">Recibimos tu pago. El recibo está en <Link to="/socio/recibos">Recibos</Link>.</Notice>
        : <Notice kind="info">Si ya pagaste, va a aparecer acá apenas Mercado Pago lo confirme. <button type="button" className="link" onClick={() => setParams({}, { replace: true })}>No llegué a pagar</button></Notice>)}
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
