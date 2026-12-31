import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useClubQuery } from '../features/auth/AuthContext';
import { AdjustForm, PAID_IN_TIME, VoidLateFeeForm, ChargeForm, ContactForm, PaymentForm, PromiseForm, ReversalForm } from '../features/accounts/forms';
import { useList } from '../features/accounts/ListContext';
import { People } from '../features/accounts/People';
import { NoticeFlow } from '../features/debtors/NoticeFlow';
import { adjustmentName, movements, type Libreta } from '../features/libreta/libreta';
import { OwedList, YearTable } from '../features/libreta/LibretaView';
import { AccountAdvances } from '../features/payments/AccountAdvances';
import { RefundForm } from '../features/payments/RefundForm';
import { useAccess } from '../features/permissions/AccessContext';
import { Dialog } from '../shared/components/Dialog';
import { Back, Done, useTitle } from '../shared/components/layout';
import { Menu } from '../shared/components/Menu';
import { Loaded, Money, Notice, Section } from '../shared/components/ui';
import { useWide } from '../shared/hooks/useWide';
import type { Account, AccountCollection, Statement } from '../shared/types/api';
import { day, paidThrough, moment, pesos, plural, shortDay, today } from '../shared/utils/format';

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
    if (!payable) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'p' || event.ctrlKey || event.metaKey || event.altKey) return;
      if ((event.target as HTMLElement).matches('input:not([type=checkbox]), select, textarea') || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      setPanel('pay');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [payable]);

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
                {payable && <button type="button" aria-keyshortcuts="P" onClick={open('pay')}>Registrar pago</button>}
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
                  <Loaded query={libreta}>{(l) => <Fees account={a} libreta={l} wide={wide} onYear={setYear} />}</Loaded>
                  <AccountAdvances accountId={id} advances={s.advances} saved={saved} />
                  <Payments accountId={id} statement={s} saved={saved} />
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

/** Lo último que pasó con la cobranza de esta familia, para el encabezado. */
function contact({ promises, notices }: AccountCollection): string {
  const promise = promises.find((p) => p.status === 'PENDING' || p.status === 'OVERDUE');
  if (promise) return promise.status === 'OVERDUE' ? `no cumplió la promesa del ${shortDay(promise.promisedOn)}` : `prometió pagar el ${shortDay(promise.promisedOn)}`;
  return notices[0] ? `último aviso ${shortDay(notices[0].at)}` : 'sin avisar';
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
      <p><Money cents={debtCents} big /></p>
      <p>
        {debtCents === 0 ? 'Al día' : overdue.length === 0 ? `Vence el ${shortDay(first!)}`
          : months > 0 ? `Debe ${plural(months, 'mes', 'meses')}, desde el ${shortDay(first!)}` : overdue.every((c) => c.lateFee) ? 'Debe solo recargos por mora' : `Debe desde el ${shortDay(first!)}`}
        {overdueCents > 0 && overdueCents < debtCents && `. ${pesos(debtCents - overdueCents)} todavía no venció`}
        {free > 0 && `. Tiene ${pesos(free)} a cuenta de la próxima cuota`}
      </p>
    </div>
  );
}

function Fees({ account, libreta: l, wide, onYear }: { account: Account; libreta: Libreta; wide: boolean; onYear: (year: number) => void }) {
  const first = Math.min(...account.people.map((p) => Number(p.joinedOn.slice(0, 4))), l.year);
  const thisYear = Number(l.today.slice(0, 4));
  const years = (
    <div className="row">
      {l.year > first && <button type="button" className="link" onClick={() => onYear(l.year - 1)}>Ver {l.year - 1}</button>}
      {l.year < thisYear && <button type="button" className="link" onClick={() => onYear(l.year + 1)}>Ver {l.year + 1}</button>}
    </div>
  );
  if (wide) return <Section title={`Cuotas ${l.year}`} actions={years}><YearTable libreta={l} /></Section>;
  const owes = l.totals.debtCents > 0;
  return (
    <Section title={owes ? 'Qué debe' : `Cuotas ${l.year}`}>
      {owes && <OwedList libreta={l} />}
      <details open={!owes || undefined}><summary>{owes ? `Ver todo ${l.year}` : 'Mes por mes'}</summary><YearTable libreta={l} />{years}</details>
    </Section>
  );
}

const RECENT = 5;

/** Los pagos, y detrás de un desplegable la cuenta corriente completa. */
function Payments({ accountId, statement: s, saved }: { accountId: string; statement: Statement; saved: Saved }) {
  const [detail, setDetail] = useState<{ chargeId?: string; paymentId?: string } | null>(null);
  const charge = s.charges.find((c) => c.id === detail?.chargeId);
  const payment = s.payments.find((p) => p.id === detail?.paymentId);
  const finish: Saved = (message) => { setDetail(null); saved(message); };
  const payments = [...s.payments].sort((a, b) => b.paidAt.localeCompare(a.paidAt)).slice(0, RECENT);
  const rows = movements(s);
  return (
    <Section title="Pagos recientes">
      {payments.length === 0 ? <p>Todavía no hay pagos.</p> : (
        <div className="table"><table>
          <thead><tr><th scope="col">Fecha</th><th scope="col">Por dónde entró</th><th scope="col" className="num">Importe</th></tr></thead>
          <tbody>
            {payments.map((p) => (
              <tr key={p.id} className="row-link">
                <th scope="row"><button type="button" className="link open" aria-label={`${p.reversal ? 'Pago revertido' : 'Pago'} del ${shortDay(p.paidAt)}`} onClick={() => setDetail({ paymentId: p.id })}>{shortDay(p.paidAt)}</button></th>
                <td>{paidThrough(p)}{p.reversal && ', revertido'}</td>
                <td className={p.reversal ? 'num off' : 'num'}>{pesos(p.amountCents)}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {rows.length > 0 && (
        <details>
          <summary>Todos los movimientos</summary>
          <div className="table"><table>
            <thead><tr><th scope="col">Fecha</th><th scope="col">Detalle</th><th scope="col" className="num">Importe</th><th scope="col" className="num">Saldo</th></tr></thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.key} className="row-link">
                  <td>{shortDay(m.date)}</td>
                  <th scope="row"><button type="button" className="link open" onClick={() => setDetail(m)}>{m.text}</button></th>
                  <td className="num">{pesos(m.amountCents)}</td>
                  <td className="num">{pesos(m.balanceCents)}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </details>
      )}
      {charge && <Dialog title={charge.concept} onClose={() => setDetail(null)}><ChargeDetail charge={charge} saved={finish} /></Dialog>}
      {payment && <Dialog title={payment.reversal ? 'Pago revertido' : 'Pago'} onClose={() => setDetail(null)}><PaymentDetail accountId={accountId} payment={payment} heldCents={s.advances.reduce((sum, a) => (a.paymentId === payment.id ? sum + a.heldCents : sum), 0)} saved={finish} /></Dialog>}
    </Section>
  );
}

function ChargeDetail({ charge: c, saved }: { charge: Statement['charges'][number]; saved: Saved }) {
  const { can } = useAccess();
  const [step, setStep] = useState<'adjust' | 'void' | null>(null);
  if (step === 'adjust') return <AdjustForm charge={c} saved={saved} />;
  if (step === 'void') return <VoidLateFeeForm fee={{ ...c, chargeId: c.id }} saved={saved} reason={c.lateFee?.sourcePaidInTime ? PAID_IN_TIME : undefined} />;
  const canVoidFee = c.lateFee !== undefined && c.outstandingCents + c.paidCents > 0 && can('payments.void');
  const canAdjust = c.outstandingCents > 0 && can(c.lateFee ? 'discounts.manage' : ['discounts.manage', 'payments.void']);
  return (
    <>
      <dl className="sum">
        <div><dt>Importe</dt><dd><Money cents={c.amountCents} /></dd></div>
        {c.adjustments.map((a, i) => <div key={i}><dt>{a.kind === 'PRICE_FREEZE' ? adjustmentName(a) : `${a.type === 'VOID' ? 'Anulado' : a.amountCents < 0 ? 'Se quitó un descuento' : 'Descuento'}: ${a.reason}`}</dt><dd><Money cents={-a.amountCents} /></dd></div>)}
        {c.paidCents > 0 && <div><dt>Pagado</dt><dd><Money cents={-c.paidCents} /></dd></div>}
        <div><dt>{c.outstandingCents > 0 ? 'Falta pagar' : 'No falta nada'}</dt><dd><Money cents={c.outstandingCents} /></dd></div>
      </dl>
      <p>{c.dueDate < today() ? 'Venció' : 'Vence'} el {day(c.dueDate)}.</p>
      {c.lateFee?.sourcePaidInTime && c.outstandingCents + c.paidCents > 0 && <Notice kind="info">La cuota se pagó antes de este recargo, pero el pago se cargó después. Fijate si corresponde anularlo.</Notice>}
      {(canAdjust || canVoidFee) && (
        <div className="dialog-actions">
          {canAdjust && <button type="button" className="secondary" onClick={() => setStep('adjust')}>{c.lateFee ? 'Bonificar' : 'Bonificar o anular'}</button>}
          {canVoidFee && <button type="button" className="secondary" onClick={() => setStep('void')}>Anular el recargo</button>}
        </div>
      )}
    </>
  );
}

function PaymentDetail({ accountId, payment: p, heldCents, saved }: { accountId: string; payment: Statement['payments'][number]; /** Reservado para cuotas adelantadas. */ heldCents: number; saved: Saved }) {
  const { can, role } = useAccess();
  const [reversing, setReversing] = useState(false);
  /** Un pago de la app no se anula: se devuelve desde el medio de cobro y acá se registra. */
  const [refunding, setRefunding] = useState(false);
  const left = p.amountCents - p.appliedCents - heldCents - p.refundedCents;
  return (
    <>
      <p><Money cents={p.amountCents} big /></p>
      <p>{paidThrough(p)}, {moment(p.paidAt)}.{p.externalReference && ` Comprobante ${p.externalReference}.`}{!p.reversal && left > 0 && ` ${pesos(left)} quedaron para las próximas cuotas.`}</p>
      {!p.reversal && heldCents > 0 && <p>{pesos(heldCents)} son de cuotas adelantadas.</p>}
      {!p.reversal && p.refundedCents > 0 && <p>Se devolvieron {pesos(p.refundedCents)}.</p>}
      {p.reversal && <Notice kind="info">Se revirtió: {p.reversal.reason}</Notice>}
      {reversing ? <ReversalForm accountId={accountId} payment={p} saved={saved} /> : refunding && p.providerName ? <RefundForm accountId={accountId} payment={p} providerName={p.providerName} saved={saved} /> : (
        <div className="dialog-actions">
          {!p.reversal && p.provider !== null && role === 'OWNER' && <button type="button" className="secondary" onClick={() => setRefunding(true)}>Registrar devolución</button>}
          {!p.reversal && p.provider === null && can('payments.void') && <button type="button" className="secondary" onClick={() => setReversing(true)}>Revertir</button>}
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
    ...promises.map((p) => ({ id: p.id, at: p.at, text: `Promesa de ${pesos(p.amountCents)} para el ${shortDay(p.promisedOn)}, ${PROMISES[p.status]}`, note: p.note, by: p.byEmail })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  if (rows.length === 0) return null;
  return (
    <Section title="Avisos y promesas">
      <table>
        <thead><tr><th scope="col">Fecha</th><th scope="col">Qué pasó</th></tr></thead>
        <tbody>{rows.slice(0, 10).map((r) => <tr key={r.id}><td>{shortDay(r.at)}</td><td>{r.text}{r.note && `. ${r.note}`}<small>{r.by}</small></td></tr>)}</tbody>
      </table>
    </Section>
  );
}
