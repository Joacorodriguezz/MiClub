import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '../../shared/api/client';
import { Dialog } from '../../shared/components/Dialog';
import { Done } from '../../shared/components/layout';
import { Field, Loaded, Money, Notice, Section, Table } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import type { NoticeAccount, NoticeReason, PaymentNotice } from '../../shared/types/api';
import { moment, plural } from '../../shared/utils/format';
import { useClub } from '../auth/AuthContext';
import { byReason, canRefund, otherGone, whatHappened } from './notices';
import { RefundForm } from './RefundForm';
import './notices.css';

/** Qué se cierra: un aviso, los de un motivo o todos los de la cuenta. */
interface Closing { account: NoticeAccount; notice?: PaymentNotice; reason?: NoticeReason; /** Los que se veían al apretar. */ ids?: string[]; count: number }

/** Avisos de pago que MiClub no pudo resolver solo. Solo para el dueño; sin avisos no ocupa lugar. */
export function NoticesSection({ query, changed }: { query: Parameters<typeof Loaded<{ accounts: NoticeAccount[] }>>[0]['query']; /** Recarga los avisos y los medios. */ changed: () => void }) {
  const [closing, setClosing] = useState<Closing | null>(null);
  const [refunding, setRefunding] = useState<{ account: NoticeAccount; notice: PaymentNotice } | null>(null);
  const [done, setDone] = useState('');
  const finish = (message: string) => {
    setClosing(null);
    setRefunding(null);
    setDone(message);
    changed();
  };
  const accounts = query.data?.accounts ?? [];
  if (query.data && accounts.length === 0 && !done) return null;
  const match = refunding?.notice.match;
  // Con el diálogo abierto, el aviso se puede resolver solo.
  const gone = (notice: PaymentNotice | undefined) => notice !== undefined && query.data !== null && !accounts.some((a) => a.notices.some((n) => n.id === notice.id));
  const resolved = <p role="status">Este aviso ya se resolvió. No hace falta que hagas nada.</p>;
  // Un repetido se cierra solo cuando ya no sobra ninguno: seguir devolviendo dejaría a la familia debiendo.
  const settled = <p role="status">Este aviso ya se resolvió: ya no hay un pago de más. No devuelvas nada más por este cobro.</p>;
  return (
    <Section title="Avisos sin procesar">
      <Done>{done}</Done>
      <Loaded query={query}>
        {() => accounts.length === 0 ? <p>No queda ninguno.</p> : accounts.map((account) => (
          <NoticesOf key={`${account.provider} ${account.providerAccountId}`} account={account}
            close={(closing) => { setDone(''); setClosing({ account, ...closing }); }}
            refund={(notice) => { setDone(''); setRefunding({ account, notice }); }} />
        ))}
      </Loaded>
      {closing && <Dialog title={closing.count === 1 ? 'Cerrar el aviso' : `Cerrar ${closing.count} avisos`} onClose={() => setClosing(null)}>{gone(closing.notice) ? resolved : <CloseForm {...closing} saved={finish} />}</Dialog>}
      {refunding && match?.paymentId && (
        <Dialog title="Registrar devolución" onClose={() => setRefunding(null)}>
          {gone(refunding.notice) ? (refunding.notice.reason === 'duplicate' ? settled : resolved) : <><p>{match.family.name}, <Money cents={match.amountCents} strong /></p>
          {refunding.notice.reason === 'duplicate' && <p>El pago a devolver es el <b>número {refunding.notice.resourceId}</b>{match.paidAt && <>, del {moment(match.paidAt)}</>}, de <Money cents={match.amountCents} />. No devuelvas el otro.</p>}
          <RefundForm accountId={match.family.id} payment={{ id: match.paymentId, amountCents: match.amountCents }}
            providerName={refunding.account.providerName} repeated={refunding.notice.reason === 'duplicate'}
            status={refunding.notice.paymentStatus === 'PARTIAL_REFUND' ? null : refunding.notice.paymentStatus} saved={finish} failed={changed} /></>}
        </Dialog>
      )}
    </Section>
  );
}

function NoticesOf({ account, close, refund }: { account: NoticeAccount; close: (closing: Omit<Closing, 'account'>) => void; refund: (notice: PaymentNotice) => void }) {
  const groups = byReason(account);
  return (
    <div className="notices">
      <h3>{accountName(account.providerName, account.providerAccountId)}</h3>
      {groups.map((g) => (
        <div key={g.reason}>
          <h4>{g.title}</h4>
          <p>{g.help}</p>
          <Table stack caption={g.title} head={['Socio', 'Qué informó', 'Recibido', { label: 'Importe', money: true }, '']}>
            {g.notices.map((n) => (
              <tr key={n.id}>
                <th scope="row" className="name">{n.match ? <Link to={`/cuentas/${n.match.family.id}`}>{n.match.family.name}</Link> : 'No se sabe de quién es'}</th>
                <td className="under full">{whatHappened(n)}{n.paymentStatus === 'PARTIAL_REFUND' && <small>MiClub registra solo devoluciones enteras.</small>}<small>Número {n.resourceId}{n.match?.paidAt && `, pagado el ${moment(n.match.paidAt)}`}</small>
                  {n.reason === 'duplicate' && canRefund(n) && <small>Este es el pago a devolver.</small>}
                  {otherGone(n) && <small>El otro pago de este cobro se devolvió, entero o en parte, y ya no cubre la cuota. No devuelvas este.</small>}</td>
                <td className="under full"><span className="unit">Recibido el </span>{moment(n.receivedAt)}</td>
                <td className="num main">{n.match && <Money cents={n.match.amountCents} />}</td>
                <td className="act">
                  {canRefund(n) && <button type="button" className="link" onClick={() => refund(n)}>Registrar devolución</button>}
                  <button type="button" className="link" onClick={() => close({ notice: n, count: 1 })}>Cerrar aviso</button>
                </td>
              </tr>
            ))}
          </Table>
          {g.notices.length > 1 && groups.length > 1 && <p><button type="button" className="link tap" onClick={() => close({ reason: g.reason, ids: g.notices.map((n) => n.id), count: g.notices.length })}>Cerrar estos {g.notices.length}</button></p>}
        </div>
      ))}
      {(account.count > 1 || canStop(account)) && <p><button type="button" className="link tap" onClick={() => close({ count: account.count })}>Cerrar todos los de esta cuenta</button></p>}
    </div>
  );
}

function CloseForm({ account, notice, reason, ids, count, saved }: Closing & { saved: (message: string) => void }) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  /** La API frena si alguno coincide con un cobro: se muestra por qué y se confirma con el mismo formulario. */
  const [warning, setWarning] = useState('');
  const whole = !notice && !reason;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body = {
      provider: account.provider, providerAccountId: account.providerAccountId, reason: form.get('reason'),
      ...(notice && { noticeId: notice.id }), ...(reason && { onlyReason: reason }), ...(ids && { noticeIds: ids }), ...(form.has('stop') && { stopNotices: true }),
    };
    void run(async () => {
      try {
        const { dismissed } = await api<{ dismissed: number }>(`/payment-methods/notices/dismiss${warning ? '?confirm=true' : ''}`, { method: 'POST', body });
        saved(dismissed === 1 ? 'Se cerró el aviso.' : `Se cerraron ${dismissed} avisos.`);
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 409 && typeof e.details.matchedNotices === 'number')) throw e;
        setWarning(e.message);
      }
    });
  }
  return (
    <form className="form" onSubmit={submit}>
      {whole && <p><b>Se cierran todos los avisos de {accountName(account.providerName, account.providerAccountId)}</b>: {byReason(account).map((g) => `${g.title.toLowerCase()} (${g.notices.length})`).join(', ')}. También los que hayan llegado recién.</p>}
      <p>Cerrar no carga ni devuelve ningún pago. Queda anotado en la actividad del club.</p>
      <Field label={count === 1 ? 'Por qué lo cerrás' : 'Por qué los cerrás'}><input name="reason" required maxLength={500} /></Field>
      {whole && canStop(account) && <label className="choice"><input type="checkbox" name="stop" /><span>No recibir más avisos de esta cuenta<small>Los de un cobro de MiClub te van a seguir llegando.</small></span></label>}
      {warning && <Notice>{warning}</Notice>}
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button className="danger" disabled={busy}>{busy ? 'Cerrando…' : warning ? 'Cerrar igual' : count === 1 ? 'Cerrar aviso' : `Cerrar ${plural(count, 'aviso', 'avisos')}`}</button></div>
    </form>
  );
}

/** Con la cuenta conectada los avisos siguen llegando igual: dejar de recibirlos solo sirve con la que ya no se puede consultar. */
const canStop = (account: NoticeAccount) => account.providerAccountId !== null && account.notices.some((n) => n.reason === 'account-unavailable');

const accountName = (provider: string, id: string | null) => id ? `${provider}, cuenta ${id}` : `${provider}, sin cuenta anotada`;
