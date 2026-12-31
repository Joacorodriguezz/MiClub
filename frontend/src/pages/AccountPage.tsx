import { useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { useClubQuery } from '../features/auth/AuthContext';
import { ChargeForm, ContactForm, PaymentForm, PromiseForm } from '../features/accounts/forms';
import { useList } from '../features/accounts/ListContext';
import { People } from '../features/accounts/People';
import { contact, Fees, History, Payments, usePayKey, type Saved } from '../features/accounts/record';
import { NoticeFlow } from '../features/debtors/NoticeFlow';
import type { Libreta } from '../features/libreta/libreta';
import { AccountAdvances } from '../features/payments/AccountAdvances';
import { useAccess } from '../features/permissions/AccessContext';
import { Dialog } from '../shared/components/Dialog';
import { Back, Done, useTitle } from '../shared/components/layout';
import { Menu } from '../shared/components/Menu';
import { Loaded, Money } from '../shared/components/ui';
import type { Account, AccountCollection, Statement } from '../shared/types/api';
import { pesos, plural, shortDay, today } from '../shared/utils/format';
import { PersonRecord } from './PersonPage';

type Query<T> = ReturnType<typeof useClubQuery<T>>;
type Panel = 'pay' | 'charge' | 'edit' | 'promise' | 'notice' | null;

/** Ficha de una cuenta: lo que deben en conjunto quienes la comparten. La misma desde Deudores y desde Socios. */
export function AccountPage() {
  const { id = '' } = useParams();
  const account = useClubQuery<Account>(`/accounts/${id}`);
  // Con una sola persona la cuenta no tiene nada propio que mostrar: es la ficha de ese socio.
  const only = account.data?.id === id && account.data.people.length === 1 ? account.data.people[0]! : null;
  // Cambiar de cuenta empieza de cero: ningún aviso ni ventana queda de la anterior.
  return only ? <PersonRecord key={only.id} id={only.id} /> : <Record key={id} id={id} account={account} />;
}

function Record({ id, account }: { id: string; account: Query<Account> }) {
  const list = useList();
  const { can, label } = useAccess();
  // Sin «Ver deudas y pagos» la plata ni se pide: queda la ficha de los socios.
  const money = can('finance.view');
  const statement = useClubQuery<Statement>(money ? `/accounts/${id}/statement` : null);
  const collection = useClubQuery<AccountCollection>(money ? `/accounts/${id}/collection` : null);
  const [year, setYear] = useState(() => Number(today().slice(0, 4)));
  const libreta = useClubQuery<Libreta>(money ? `/accounts/${id}/libreta?year=${year}` : null);
  const [panel, setPanel] = useState<Panel>(null);
  const [done, setDone] = useState<ReactNode>(null);
  useTitle(account.data?.name ?? 'Ficha');

  const reload = () => { account.reload(); statement.reload(); libreta.reload(); collection.reload(); list.changed(); };
  const open = (name: Panel) => () => { setDone(null); setPanel(name); };
  const close = () => setPanel(null);
  const saved: Saved = (message = null) => { setPanel(null); setDone(message); reload(); };

  const payable = can('payments.record') && statement.data !== null;
  usePayKey(payable, () => setPanel('pay'));

  const owes = statement.data !== null && statement.data.totals.debtCents > 0;
  const more = [
    can('debtors.notify') && owes && <button key="promise" type="button" onClick={open('promise')}>Anotar promesa</button>,
    can('billing.issue') && money && <button key="charge" type="button" onClick={open('charge')}>Agregar cargo</button>,
    can('members.edit') && <button key="edit" type="button" onClick={open('edit')}>Editar contacto</button>,
  ].filter(Boolean);
  return (
    <article>
      <Back to={`${list.base}?${list.search}`} label={list.label} />
      <Loaded query={account}>
        {(a) => (
          <>
            <header className="top">
              <div><h1>{a.name}</h1><p>{[a.phone ?? 'Sin teléfono', a.email, owes && collection.data && contact(collection.data)].filter(Boolean).join(', ')}</p></div>
              <div className="acts">
                {payable && <button type="button" aria-keyshortcuts="P" onClick={open('pay')}>Cobrar</button>}
                {can('debtors.notify') && owes && <button type="button" className="secondary" onClick={open('notice')}>Avisar</button>}
                {more.length > 0 && <Menu label="Más">{more}</Menu>}
              </div>
            </header>
            <Done>{done}</Done>
            {!money && <p className="section">Para ver las deudas y los pagos te falta el permiso «{label('finance.view')}».</p>}
            {money && <Loaded query={statement}>
              {(s) => (
                <>
                  <Balance statement={s} />
                  <Loaded query={libreta}>{(l) => <Fees libreta={l} first={Math.min(l.year, ...a.people.map((p) => Number(p.joinedOn.slice(0, 4))))} onYear={setYear} />}</Loaded>
                  <AccountAdvances accountId={id} advances={s.advances} saved={saved} />
                  <Payments accountId={id} statement={s} saved={saved} />
                </>
              )}
            </Loaded>}
            {collection.data && <History collection={collection.data} />}
            <People account={a} saved={saved} />
            {panel === 'pay' && statement.data && <Dialog title="Cobrar" onClose={close}><PaymentForm account={a} statement={statement.data} saved={saved} /></Dialog>}
            {panel === 'charge' && <Dialog title="Agregar cargo" onClose={close}><ChargeForm accountId={id} saved={saved} /></Dialog>}
            {panel === 'edit' && <Dialog title="Editar contacto" onClose={close}><ContactForm account={a} saved={saved} /></Dialog>}
            {panel === 'promise' && statement.data && <Dialog title="Anotar promesa" onClose={close}><PromiseForm accountId={id} debtCents={statement.data.totals.debtCents} saved={saved} /></Dialog>}
            {panel === 'notice' && <NoticeFlow accountIds={[id]} onNoticed={() => undefined} onClose={() => { close(); collection.reload(); list.changed(); }} />}
          </>
        )}
      </Loaded>
    </article>
  );
}

function Balance({ statement: { totals, charges } }: { statement: Statement }) {
  const { debtCents, overdueCents, advanceCents } = totals;
  const free = totals.creditCents - advanceCents;
  const open = charges.filter((c) => c.outstandingCents > 0);
  const overdue = open.filter((c) => c.overdue);
  const first = (overdue.length > 0 ? overdue : open).map((c) => c.dueDate).sort()[0];
  // Un recargo no es otro mes que se debe.
  const months = new Set(overdue.filter((c) => !c.lateFee).flatMap((c) => (c.period ? [`${c.period.year}-${c.period.month}`] : []))).size;
  return (
    <div className="owes" role="group" aria-label="Deuda">
      {debtCents > 0 && <p><Money cents={debtCents} big /></p>}
      <p className={debtCents === 0 ? 'settled' : undefined}>
        {debtCents === 0 ? 'Al día' : overdue.length === 0 ? `Vence el ${shortDay(first!)}`
          : months > 0 ? `Debe ${plural(months, 'mes', 'meses')}, desde el ${shortDay(first!)}` : overdue.every((c) => c.lateFee) ? 'Debe solo recargos por mora' : `Debe desde el ${shortDay(first!)}`}
        {overdueCents > 0 && overdueCents < debtCents && `. ${pesos(debtCents - overdueCents)} todavía no venció`}
        {free > 0 && `. Tiene ${pesos(free)} a cuenta de la próxima cuota`}
      </p>
    </div>
  );
}
