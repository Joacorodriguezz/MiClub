import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useClubQuery } from '../features/auth/AuthContext';
import { AdjustForm, ChargeForm, ContactForm, PaymentForm, PromiseForm, ReversalForm } from '../features/accounts/forms';
import { useList } from '../features/accounts/ListContext';
import { People } from '../features/accounts/People';
import { NoticeFlow } from '../features/debtors/NoticeFlow';
import { hasCharges, movements, type Libreta } from '../features/libreta/libreta';
import { Legend, LibretaRow, linesOf, noFeesText, useFreshCells } from '../features/libreta/LibretaView';
import { useAccess } from '../features/permissions/AccessContext';
import { Dialog } from '../shared/components/Dialog';
import { Back, Done, useTitle } from '../shared/components/layout';
import { Loaded, Loading, Money, Notice, Section } from '../shared/components/ui';
import { useWide } from '../shared/hooks/useWide';
import type { Account, AccountCollection, Statement } from '../shared/types/api';
import { capital, day, METHODS, moment, pesos, shortDay, today } from '../shared/utils/format';

type Panel = 'pay' | 'charge' | 'edit' | 'promise' | 'notice' | null;
type Saved = (message?: ReactNode) => void;

/** Ficha de una familia. La misma desde Deudores y desde Socios. */
export function AccountPage() {
  const { id = '' } = useParams();
  // Cambiar de familia empieza de cero: ningún aviso ni ventana queda de la anterior.
  return <Record key={id} id={id} />;
}

function Record({ id }: { id: string }) {
  const list = useList();
  const { can, label } = useAccess();
  // Sin «Ver deudas y pagos» la plata ni se pide: queda la ficha de los socios.
  const money = can('finance.view');
  const wide = useWide();
  const account = useClubQuery<Account>(`/accounts/${id}`);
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
  useEffect(() => {
    if (!wide || !payable) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'p' || event.ctrlKey || event.metaKey || event.altKey) return;
      if ((event.target as HTMLElement).matches('input:not([type=checkbox]), select, textarea') || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      setPanel('pay');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [wide, payable]);

  return (
    <article className="record">
      <header className="band slim">
        <Back to={`${list.base}?${list.search}`} label={list.label} />
        {account.data && <div><h1>{account.data.name}</h1><p className="num">{[account.data.phone, account.data.email].filter(Boolean).join(', ') || 'Sin teléfono ni email'}</p></div>}
      </header>
      <Loaded query={account}>
        {(a) => (
          <>
            {!money && (
              <>
                <p className="section">Para ver las deudas y los pagos te falta el permiso «{label('finance.view')}».</p>
                {can('members.edit') && <div className="more-actions"><button type="button" className="link" onClick={open('edit')}>Editar contacto</button></div>}
                <Done>{done}</Done>
              </>
            )}
            {money && <Loaded query={statement}>
              {(s) => (
                <>
                  <Balance statement={s} collection={collection.data} />
                  <div className="actions">
                    {can('payments.record') && <button type="button" onClick={open('pay')}>Registrar pago</button>}
                    {can('debtors.notify') && s.totals.debtCents > 0 && <button type="button" className="secondary" onClick={open('notice')}>{a.phone ? 'Escribirle' : 'Copiar mensaje'}</button>}
                  </div>
                  <div className="more-actions">
                    {can('debtors.notify') && s.totals.debtCents > 0 && <button type="button" className="link" onClick={open('promise')}>Anotar promesa</button>}
                    {can('billing.issue') && <button type="button" className="link" onClick={open('charge')}>Agregar cargo</button>}
                    {can('members.edit') && <button type="button" className="link" onClick={open('edit')}>Editar contacto</button>}
                  </div>
                  <Done>{done}</Done>
                  <Loaded query={libreta}>{(l) => <LibretaView accountId={id} account={a} libreta={l} onYear={setYear} />}</Loaded>
                  {libreta.loading && <Loading label="Cargando la libreta…" />}
                  <Movements accountId={id} statement={s} saved={saved} />
                </>
              )}
            </Loaded>}
            {collection.data && <History collection={collection.data} />}
            <People account={a} saved={saved} />
            {panel === 'pay' && statement.data && <Dialog title="Registrar pago" onClose={close}><PaymentForm account={a} statement={statement.data} saved={saved} /></Dialog>}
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

function Balance({ statement: s, collection }: { statement: Statement; collection: AccountCollection | null }) {
  const { debtCents, overdueCents, creditCents } = s.totals;
  const promise = collection?.promises.find((p) => p.status === 'PENDING' || p.status === 'OVERDUE');
  const notice = collection?.notices[0];
  return (
    <div className="owes">
      <p>{debtCents > 0 ? 'Debe en total' : creditCents > 0 ? 'No debe nada. A favor tiene' : 'No debe nada'}
        {debtCents > 0 || creditCents > 0 ? <Money cents={debtCents > 0 ? debtCents : creditCents} big /> : <span className="money big">Al día</span>}</p>
      <p>
        {overdueCents > 0 && overdueCents < debtCents && <span className="num">Vencido: {pesos(overdueCents)}<br /></span>}
        {debtCents > 0 && creditCents > 0 && <span className="num">A favor: {pesos(creditCents)}<br /></span>}
        {debtCents > 0 && (promise ? `Prometió pagar el ${shortDay(promise.promisedOn)}${promise.status === 'OVERDUE' ? ' y no pagó' : ''}` : notice ? `Último aviso: ${shortDay(notice.at)}` : 'Sin avisar')}
      </p>
    </div>
  );
}

function LibretaView({ accountId, account, libreta: l, onYear }: { accountId: string; account: Account; libreta: Libreta; onYear: (year: number) => void }) {
  const [params, setParams] = useSearchParams();
  const fresh = useFreshCells(`${accountId}.${l.year}`, l);
  const accountLine = l.accountLine && hasCharges(l.accountLine) ? l.accountLine : null;
  const people = l.people.filter((p) => p.status !== 'INACTIVE' || p.lines.some(hasCharges));
  // Clubes que cobran una sola cuota por familia: no hay nada propio de cada integrante.
  const own = people.some((p) => p.lines.some(hasCharges));
  const person = own ? people.find((p) => p.personId === params.get('socio')) ?? people.find((p) => p.totals.debtCents > 0) ?? people[0] : undefined;
  const enrollments = useClubQuery<{ enrollments: { disciplineId: string; endedOn: string | null; category: { name: string } | null }[] }>(person ? `/people/${person.personId}/enrollments` : null);
  const lines = person ? linesOf(l, person.personId) : [];
  const shown = accountLine ? [...lines, accountLine] : lines;
  const first = Math.min(...account.people.map((p) => Number(p.joinedOn.slice(0, 4))), l.year);
  const thisYear = Number(l.today.slice(0, 4));
  const choose = (personId: string) => setParams((current) => { const next = new URLSearchParams(current); next.set('socio', personId); return next; }, { replace: true });
  return (
    <>
      {own && people.length > 1 && (
        <div className="family section" role="group" aria-label="Integrantes">
          {people.map((p) => {
            const cents = p.totals.debtCents;
            return <button key={p.personId} type="button" aria-current={p === person ? 'true' : undefined} onClick={() => choose(p.personId)}><b>{firstName(p.name)}</b><span className="num">{cents > 0 ? pesos(cents) : 'al día'}</span></button>;
          })}
        </div>
      )}
      <h2>Libreta {l.year}{person && people.length > 1 ? ` de ${firstName(person.name)}` : ''}</h2>
      {lines.map((line) => (
        <LibretaRow key={line.disciplineId ?? ''} line={line} owner={person!.personId} fresh={fresh}
          detail={enrollments.data?.enrollments.find((e) => e.disciplineId === line.disciplineId && !e.endedOn)?.category?.name} />
      ))}
      {accountLine && <LibretaRow line={accountLine} owner="" fresh={fresh} title={own ? accountLine.name : 'Cuota'} />}
      {shown.length === 0 ? <p>{noFeesText(l.year)}</p> : <Legend lines={shown} />}
      {l.otherYears.debtCents > 0 && <p>Además debe {pesos(l.otherYears.debtCents)} de otros años.</p>}
      <div className="more-actions">
        {l.year > first && <button type="button" className="link" onClick={() => onYear(l.year - 1)}>Ver {l.year - 1}</button>}
        {l.year < thisYear && <button type="button" className="link" onClick={() => onYear(l.year + 1)}>Ver {l.year + 1}</button>}
      </div>
    </>
  );
}
const firstName = (name: string) => name.split(', ').at(-1)!;

const RECENT = 12;

function Movements({ accountId, statement: s, saved }: { accountId: string; statement: Statement; saved: Saved }) {
  const [all, setAll] = useState(false);
  const [detail, setDetail] = useState<{ chargeId?: string; paymentId?: string } | null>(null);
  const rows = movements(s);
  const charge = s.charges.find((c) => c.id === detail?.chargeId);
  const payment = s.payments.find((p) => p.id === detail?.paymentId);
  const finish: Saved = (message) => { setDetail(null); saved(message); };
  return (
    <>
      <h2>Movimientos</h2>
      {rows.length === 0 ? <p>Todavía no se le cobró ni pagó nada.</p> : (
        <>
          <table className="ledger">
            <thead><tr><th scope="col">Fecha</th><th scope="col">Detalle</th><th scope="col" className="num">Importe</th><th scope="col" className="num">Saldo</th></tr></thead>
            <tbody>
              {(all ? rows : rows.slice(0, RECENT)).map((m) => (
                <tr key={m.key}>
                  <td className="num">{shortDay(m.date)}</td>
                  <td><button type="button" onClick={() => setDetail(m)}>{m.text}</button></td>
                  <td className="num">{pesos(m.amountCents)}</td>
                  <td className="num"><b>{pesos(m.balanceCents)}</b></td>
                </tr>
              ))}
            </tbody>
          </table>
          {!all && rows.length > RECENT && <button type="button" className="link" onClick={() => setAll(true)}>Ver los {rows.length - RECENT} anteriores</button>}
        </>
      )}
      {charge && <Dialog title={charge.concept} onClose={() => setDetail(null)}><ChargeDetail charge={charge} saved={finish} /></Dialog>}
      {payment && <Dialog title={payment.reversal ? 'Pago revertido' : 'Pago'} onClose={() => setDetail(null)}><PaymentDetail accountId={accountId} payment={payment} saved={finish} /></Dialog>}
    </>
  );
}

function ChargeDetail({ charge: c, saved }: { charge: Statement['charges'][number]; saved: Saved }) {
  const { can } = useAccess();
  const [adjusting, setAdjusting] = useState(false);
  if (adjusting) return <AdjustForm charge={c} saved={saved} />;
  return (
    <>
      <dl className="sum">
        <div><dt>Importe</dt><dd><Money cents={c.amountCents} /></dd></div>
        {c.adjustments.map((a, i) => <div key={i}><dt>{a.type === 'VOID' ? 'Anulado' : 'Descuento'}: {a.reason}</dt><dd><Money cents={-a.amountCents} /></dd></div>)}
        {c.paidCents > 0 && <div><dt>Pagado</dt><dd><Money cents={-c.paidCents} /></dd></div>}
        <div><dt>{c.outstandingCents > 0 ? 'Falta pagar' : 'No falta nada'}</dt><dd><Money cents={c.outstandingCents} /></dd></div>
      </dl>
      <p>{c.dueDate < today() ? 'Venció' : 'Vence'} el {day(c.dueDate)}.</p>
      {c.outstandingCents > 0 && can(['discounts.manage', 'payments.void']) && (
        <div className="dialog-actions"><button type="button" className="secondary" onClick={() => setAdjusting(true)}>Bonificar o anular</button></div>
      )}
    </>
  );
}

function PaymentDetail({ accountId, payment: p, saved }: { accountId: string; payment: Statement['payments'][number]; saved: Saved }) {
  const { can } = useAccess();
  const [reversing, setReversing] = useState(false);
  const left = p.amountCents - p.appliedCents;
  return (
    <>
      <p><Money cents={p.amountCents} big /></p>
      <p>{METHODS[p.method]}, {moment(p.paidAt)}.{p.externalReference && ` Comprobante ${p.externalReference}.`}{!p.reversal && left > 0 && ` Quedaron ${pesos(left)} a favor.`}</p>
      {p.reversal && <Notice kind="info">Se revirtió: {p.reversal.reason}</Notice>}
      {reversing ? <ReversalForm accountId={accountId} payment={p} saved={saved} /> : (
        <div className="dialog-actions">
          {!p.reversal && p.method !== 'MERCADO_PAGO' && can('payments.void') && <button type="button" className="secondary" onClick={() => setReversing(true)}>Revertir</button>}
          <Link className="button" to={`/pagos/${p.id}/constancia`}>Ver recibo</Link>
        </div>
      )}
    </>
  );
}

const CHANNELS = { WHATSAPP: 'por WhatsApp', PHONE: 'por teléfono', EMAIL: 'por email', IN_PERSON: 'en persona', OTHER: 'con el mensaje copiado' };
const PROMISES = { PENDING: 'vigente', FULFILLED: 'cumplida', OVERDUE: 'vencida, no pagó', SUPERSEDED: 'reemplazada por otra' };

function History({ collection: { notices, promises } }: { collection: AccountCollection }) {
  const rows = [
    ...notices.map((n) => ({ id: n.id, at: n.at, text: `Aviso ${CHANNELS[n.channel]}`, note: n.note, by: n.byEmail })),
    ...promises.map((p) => ({ id: p.id, at: p.at, text: `Prometió pagar ${pesos(p.amountCents)} el ${shortDay(p.promisedOn)}: ${PROMISES[p.status]}`, note: p.note, by: p.byEmail })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  if (rows.length === 0) return null;
  return (
    <Section title="Avisos y promesas">
      <ul className="rows">
        {rows.slice(0, 10).map((r) => <li key={r.id}>{capital(r.text)}{r.note && `. ${r.note}`}<small>{moment(r.at)}, {r.by}</small></li>)}
      </ul>
    </Section>
  );
}
