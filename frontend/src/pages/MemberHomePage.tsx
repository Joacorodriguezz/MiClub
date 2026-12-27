import { useEffect, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { WithAccount } from '../features/auth/MemberAccounts';
import { useMember, useMemberQuery } from '../features/auth/MemberContext';
import { hasCharges, type Libreta, type PersonLibreta } from '../features/libreta/libreta';
import { Legend, LibretaRow, linesOf, noFeesText, useFreshCells } from '../features/libreta/LibretaView';
import { OwnLinks } from '../layouts/MemberLayout/MemberLayout';
import { useTitle } from '../shared/components/layout';
import { ClubLine, Loaded, Notice } from '../shared/components/ui';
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

  const amount = pesos(account.debtCents);
  const family = account.people.length > 1;
  return (
    <div className="page">
      <header className="band">
        <ClubLine name={club.name} clubs={clubs} value={club.id} onChange={selectClub} />
        {account.debtCents > 0
          ? <h1 className="owed-title"><small>{family ? `${account.name} debe` : 'Debés'}</small><span className={amount.length > 9 ? 'num long' : 'num'}>{amount}</span></h1>
          : <h1 className="owed-title"><small>{account.name}</small><span>Al día</span></h1>}
        {account.creditCents > 0 && <p>Tenés {pesos(account.creditCents)} a favor. Se descuenta de la próxima cuota.</p>}
        {account.debtCents > 0 && <Link className="button wide owed-pay" to="/socio/pagar">Pagar</Link>}
      </header>
      {returning && (paid
        ? <Notice kind="ok">Recibimos tu pago. El recibo está en <Link to="/socio/recibos">Recibos</Link>.</Notice>
        : <Notice kind="info">Si ya pagaste, va a aparecer acá apenas Mercado Pago lo confirme. <button type="button" className="link" onClick={() => setParams({}, { replace: true })}>No llegué a pagar</button></Notice>)}
      {picker}
      <Loaded query={query}>{(l) => <Libretas account={account} libreta={l} />}</Loaded>
      <OwnLinks />
    </div>
  );
}

const debtOf = (p: PersonLibreta) => p.lines.reduce((sum, line) => sum + line.totals.debtCents, 0);

function Libretas({ account, libreta: l }: { account: MemberAccount; libreta: Libreta }) {
  const [chosen, choose] = useState<string | null>(null);
  const fresh = useFreshCells(`${account.id}.${l.year}`, l);
  const people = l.people.filter((p) => p.status !== 'INACTIVE' || p.lines.some(hasCharges));
  const own = people.some((p) => p.lines.some(hasCharges));
  const person = own ? people.find((p) => p.personId === chosen) ?? people.find((p) => debtOf(p) > 0) ?? people[0] : undefined;
  const accountLine = l.accountLine && hasCharges(l.accountLine) ? l.accountLine : null;
  const lines = person ? linesOf(l, person.personId) : [];
  const shown = accountLine ? [...lines, accountLine] : lines;
  const inLibreta = people.reduce((sum, p) => sum + debtOf(p), 0) + (accountLine?.totals.debtCents ?? 0);
  const firstName = (p: PersonLibreta) => p.name.split(', ').at(-1)!;
  return (
    <>
      {own && people.length > 1 && (
        <div className="family" role="group" aria-label="Tu familia" data-testid="people">
          {people.map((p) => (
            <button key={p.personId} type="button" aria-current={p === person ? 'true' : undefined} onClick={() => choose(p.personId)}>
              <b>{firstName(p)}</b><span className="num">{debtOf(p) > 0 ? pesos(debtOf(p)) : 'al día'}</span>
            </button>
          ))}
        </div>
      )}
      {!own && people.length > 0 && <p className="section" data-testid="people">{people.map(firstName).join(', ')}</p>}
      <h2 className="sr">Libreta {l.year}</h2>
      {lines.map((line) => <LibretaRow key={line.disciplineId ?? ''} line={line} owner={person!.personId} fresh={fresh} />)}
      {accountLine && <LibretaRow line={accountLine} owner="" fresh={fresh} title={own ? 'De toda la familia' : `Cuota social ${l.year}`} />}
      {shown.length === 0 ? <p className="section">{noFeesText(l.year)}</p> : <Legend lines={shown} />}
      {account.debtCents > inLibreta && inLibreta >= 0 && (
        <p>{inLibreta > 0 ? 'Además hay' : 'Hay'} {pesos(account.debtCents - inLibreta)} de otros cargos o de años anteriores. El detalle está en <Link to="/socio/pagar">Pagar</Link>.</p>
      )}
    </>
  );
}
