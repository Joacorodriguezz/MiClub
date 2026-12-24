import { useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { PersonFields, readPerson } from '../features/people/PersonFields';
import { Field, Loaded, Money, Notice, Section, Table } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { Account, Category, CollectionMessage, Person, Statement } from '../shared/types/api';
import { day, METHODS, moment, parsePesos, pesos, today } from '../shared/utils/format';

const CHARGE_STATUS = { PENDING: 'Pendiente', PARTIAL: 'Parcial', PAID: 'Pagado', VOIDED: 'Anulado', WAIVED: 'Bonificado' };
const PERSON_STATUS = { ACTIVE: 'Activo', SUSPENDED: 'Suspendido', INACTIVE: 'Baja' };

export function AccountPage() {
  const { id = '' } = useParams();
  const account = useClubQuery<Account>(`/accounts/${id}`);
  const statement = useClubQuery<Statement>(`/accounts/${id}/statement`);
  const [panel, setPanel] = useState<'pay' | 'charge' | 'edit' | null>(null);
  const toggle = (name: typeof panel) => () => setPanel(panel === name ? null : name);
  const saved = () => {
    setPanel(null);
    account.reload();
    statement.reload();
  };
  return (
    <>
      <p><Link to="/cuentas">← Socios</Link></p>
      <Loaded query={account}>
        {(a) => (
          <>
            <header className="title">
              <div><h1>{a.name}</h1><p className="muted">{[a.phone, a.email].filter(Boolean).join(' · ') || 'Sin datos de contacto'}</p></div>
              <div className="row">
                <button type="button" onClick={toggle('pay')} aria-expanded={panel === 'pay'}>Registrar pago</button>
                <button type="button" className="secondary" onClick={toggle('charge')} aria-expanded={panel === 'charge'}>Agregar cargo</button>
                <button type="button" className="secondary" onClick={toggle('edit')} aria-expanded={panel === 'edit'}>Editar contacto</button>
              </div>
            </header>
            {panel === 'pay' && <PaymentForm accountId={id} statement={statement.data} saved={saved} />}
            {panel === 'charge' && <ChargeForm accountId={id} saved={saved} />}
            {panel === 'edit' && <ContactForm account={a} saved={saved} />}
            <Loaded query={statement}>{(s) => <StatementView accountId={id} statement={s} saved={saved} />}</Loaded>
            <People account={a} saved={saved} />
          </>
        )}
      </Loaded>
    </>
  );
}

function StatementView({ accountId, statement: s, saved }: { accountId: string; statement: Statement; saved: () => void }) {
  return (
    <>
      <section className="card lead-stat">
        <h2>{s.totals.overdueCents > 0 ? 'En mora' : s.totals.debtCents > 0 ? 'Con cuotas por vencer' : 'Al día'}</h2>
        <p><Money cents={s.totals.debtCents} strong /> de deuda{s.totals.overdueCents > 0 && <>, <Money cents={s.totals.overdueCents} /> vencidos</>}</p>
        {s.totals.creditCents > 0 && <p>Saldo a favor: <Money cents={s.totals.creditCents} /></p>}
        {s.totals.debtCents > 0 && <ShareLink accountId={accountId} />}
      </section>
      <Section title="Cargos">
        {s.charges.length === 0 ? <p className="empty">Sin cargos.</p> : (
          <Table caption="Cargos" head={['Concepto', 'Vence', 'Estado', { label: 'Importe', money: true }, { label: 'Falta pagar', money: true }, '']}>
            {[...s.charges].reverse().map((c) => <ChargeRow key={c.id} charge={c} saved={saved} />)}
          </Table>
        )}
      </Section>
      <Section title="Pagos">
        {s.payments.length === 0 ? <p className="empty">Sin pagos.</p> : (
          <Table caption="Pagos" head={['Fecha', 'Medio', { label: 'Importe', money: true }, 'Detalle', '']}>
            {[...s.payments].reverse().map((p) => <PaymentRow key={p.id} accountId={accountId} payment={p} saved={saved} />)}
          </Table>
        )}
      </Section>
    </>
  );
}

function ShareLink({ accountId }: { accountId: string }) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  const [message, setMessage] = useState<CollectionMessage | null>(null);
  const [copied, setCopied] = useState(false);
  if (message) {
    return (
      <p className="row">
        {message.whatsappUrl ? <a className="button" href={message.whatsappUrl} target="_blank" rel="noreferrer">Abrir WhatsApp</a>
          : <span className="muted">Falta un teléfono con código de área para WhatsApp.</span>}
        <button type="button" className="secondary" onClick={() => void navigator.clipboard.writeText(message.message).then(() => setCopied(true))}>
          {copied ? 'Copiado' : 'Copiar mensaje'}
        </button>
        {!message.link && <span className="muted">El mensaje va sin link: el cobro online no está configurado.</span>}
      </p>
    );
  }
  return (
    <>
      <button type="button" className="secondary" disabled={busy} onClick={() => void run(async () => {
        const { messages } = await api<{ messages: CollectionMessage[] }>('/collection-messages', { method: 'POST', body: { accountIds: [accountId] } });
        setMessage(messages[0] ?? null);
      })}>Preparar mensaje de cobro</button>
      <Notice>{error}</Notice>
    </>
  );
}

function ChargeRow({ charge: c, saved }: { charge: Statement['charges'][number]; saved: () => void }) {
  const { api } = useClub();
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<'DISCOUNT' | 'VOID'>('DISCOUNT');
  const { run, busy, error, setError } = useAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const amountCents = type === 'VOID' ? undefined : parsePesos(String(form.get('amount')));
    if (amountCents === null) return setError('Escribí el importe así: 15.000 o 15000,50');
    void run(async () => {
      await api(`/charges/${c.id}/adjustments`, { method: 'POST', body: { type, amountCents, reason: form.get('reason') } });
      setOpen(false);
      saved();
    });
  }
  return (
    <>
      <tr>
        <th scope="row">
          {c.concept}
          {c.adjustments.map((a, i) => (
            <small key={i}>{a.type === 'VOID' ? 'Anulado' : 'Bonificación'} {pesos(a.amountCents)}: {a.reason}</small>
          ))}
        </th>
        <td>{day(c.dueDate)}</td>
        <td><span className={`tag ${c.overdue ? 'bad' : c.status === 'PAID' ? 'ok' : ''}`}>{c.overdue ? 'Vencido' : CHARGE_STATUS[c.status]}</span></td>
        <td className="num"><Money cents={c.amountCents} /></td>
        <td className="num"><Money cents={c.outstandingCents} /></td>
        <td>{c.outstandingCents > 0 && <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>Bonificar o anular</button>}</td>
      </tr>
      {open && (
        <tr><td colSpan={6}>
          <form className="inline" onSubmit={submit}>
            <Field label="Qué hacer">
              <select value={type} onChange={(e) => setType(e.target.value as typeof type)}>
                <option value="DISCOUNT">Bonificar una parte o todo</option><option value="VOID">Anular lo que falta pagar</option>
              </select>
            </Field>
            {type === 'DISCOUNT' && <Field label="Importe"><input name="amount" required inputMode="decimal" /></Field>}
            <Field label="Motivo"><input name="reason" required maxLength={1000} /></Field>
            <button disabled={busy}>{type === 'VOID' ? 'Anular cargo' : 'Bonificar'}</button>
            <Notice>{error}</Notice>
          </form>
        </td></tr>
      )}
    </>
  );
}

function PaymentRow({ accountId, payment: p, saved }: { accountId: string; payment: Statement['payments'][number]; saved: () => void }) {
  const { api } = useClub();
  const [open, setOpen] = useState(false);
  const { run, busy, error } = useAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = new FormData(event.currentTarget).get('reason');
    void run(async () => {
      await api(`/accounts/${accountId}/payments/${p.id}/reversal`, { method: 'POST', body: { reason } });
      setOpen(false);
      saved();
    });
  }
  return (
    <>
      <tr className={p.reversal ? 'reversed' : undefined}>
        <td>{moment(p.paidAt)}</td>
        <td>{METHODS[p.method]}</td>
        <td className="num"><Money cents={p.amountCents} /></td>
        <td>{p.reversal ? <>Revertido: {p.reversal.reason}</> : p.amountCents > p.appliedCents ? <>{pesos(p.amountCents - p.appliedCents)} a favor</> : 'Aplicado'}</td>
        <td className="row">
          <Link to={`/pagos/${p.id}/constancia`}>Constancia</Link>
          {!p.reversal && p.method !== 'MERCADO_PAGO' && <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>Revertir</button>}
        </td>
      </tr>
      {open && (
        <tr><td colSpan={5}>
          <form className="inline" onSubmit={submit}>
            <Field label="Por qué se revierte" hint="El pago queda en la historia y la deuda se reabre."><input name="reason" required maxLength={1000} /></Field>
            <button disabled={busy}>Revertir pago</button>
            <Notice>{error}</Notice>
          </form>
        </td></tr>
      )}
    </>
  );
}

function PaymentForm({ accountId, statement, saved }: { accountId: string; statement: Statement | null; saved: () => void }) {
  const { api } = useClub();
  const { run, busy, error, setError } = useAction();
  // Una clave por formulario: reintentar tras un corte no registra el pago dos veces.
  const key = useRef(crypto.randomUUID());
  const open = statement?.charges.filter((c) => c.outstandingCents > 0) ?? [];
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const amountCents = parsePesos(String(form.get('amount')));
    if (!amountCents) return setError('Escribí el importe así: 15.000 o 15000,50');
    const date = String(form.get('paidOn'));
    void run(async () => {
      await api(`/accounts/${accountId}/payments`, {
        method: 'POST', headers: { 'Idempotency-Key': key.current },
        body: {
          amountCents, method: form.get('method'), externalReference: form.get('reference'), notes: form.get('notes'),
          chargeId: form.get('chargeId') || undefined,
          paidAt: date === today() ? undefined : `${date}T12:00:00-03:00`,
        },
      });
      saved();
    });
  }
  return (
    <form className="card form" onSubmit={submit}>
      <h2>Registrar pago</h2>
      <div className="grid">
        <Field label="Importe"><input name="amount" required inputMode="decimal" autoFocus defaultValue={statement && statement.totals.debtCents > 0 ? pesos(statement.totals.debtCents).slice(2) : ''} /></Field>
        <Field label="Medio"><select name="method"><option value="CASH">Efectivo</option><option value="TRANSFER">Transferencia</option><option value="OTHER">Otro</option></select></Field>
        <Field label="Fecha"><input name="paidOn" type="date" required max={today()} defaultValue={today()} /></Field>
        <Field label="Aplicar a">
          <select name="chargeId"><option value="">Lo más viejo primero</option>{open.map((c) => <option key={c.id} value={c.id}>{c.concept}</option>)}</select>
        </Field>
        <Field label="Comprobante (opcional)"><input name="reference" maxLength={200} /></Field>
        <Field label="Nota (opcional)"><input name="notes" maxLength={1000} /></Field>
      </div>
      <Notice>{error}</Notice>
      <button disabled={busy}>Registrar pago</button>
    </form>
  );
}

function ChargeForm({ accountId, saved }: { accountId: string; saved: () => void }) {
  const { api } = useClub();
  const { run, busy, error, setError } = useAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const amountCents = parsePesos(String(form.get('amount')));
    if (!amountCents) return setError('Escribí el importe así: 15.000 o 15000,50');
    void run(async () => {
      await api(`/accounts/${accountId}/charges`, {
        method: 'POST', body: { type: form.get('type'), concept: form.get('concept'), amountCents, dueDate: form.get('dueDate') },
      });
      saved();
    });
  }
  return (
    <form className="card form" onSubmit={submit}>
      <h2>Agregar cargo</h2>
      <div className="grid">
        <Field label="Tipo"><select name="type"><option value="EXTRAORDINARY">Cuota extraordinaria</option><option value="REGISTRATION">Matrícula</option></select></Field>
        <Field label="Concepto"><input name="concept" required maxLength={200} /></Field>
        <Field label="Importe"><input name="amount" required inputMode="decimal" /></Field>
        <Field label="Vence"><input name="dueDate" type="date" required defaultValue={today()} /></Field>
      </div>
      <Notice>{error}</Notice>
      <button disabled={busy}>Agregar cargo</button>
    </form>
  );
}

function ContactForm({ account, saved }: { account: Account; saved: () => void }) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    void run(async () => {
      await api(`/accounts/${account.id}`, { method: 'PATCH', body });
      saved();
    });
  }
  return (
    <form className="card form" onSubmit={submit}>
      <h2>Editar contacto</h2>
      <div className="grid">
        <Field label="Nombre de la cuenta"><input name="name" required maxLength={200} defaultValue={account.name} /></Field>
        <Field label="Teléfono"><input name="phone" type="tel" maxLength={50} defaultValue={account.phone ?? ''} /></Field>
        <Field label="Email"><input name="email" type="email" maxLength={200} defaultValue={account.email ?? ''} /></Field>
      </div>
      <Notice>{error}</Notice>
      <button disabled={busy}>Guardar contacto</button>
    </form>
  );
}

function People({ account, saved }: { account: Account; saved: () => void }) {
  const { api } = useClub();
  const categories = useClubQuery<{ categories: Category[] }>('/categories');
  const [editing, setEditing] = useState<string | null>(null);
  const { run, busy, error } = useAction();
  const send = (path: string, method: 'POST' | 'PATCH', body: unknown) => run(async () => {
    await api(path, { method, body });
    setEditing(null);
    saved();
  });
  const form = (person?: Person) => (
    <form className="form" onSubmit={(event) => {
      event.preventDefault();
      const body = readPerson(new FormData(event.currentTarget));
      void (person ? send(`/people/${person.id}`, 'PATCH', body) : send(`/accounts/${account.id}/people`, 'POST', body));
    }}>
      <PersonFields categories={categories.data?.categories ?? []} person={person} />
      <Notice>{error}</Notice>
      <button disabled={busy || !categories.data}>Guardar socio</button>
    </form>
  );
  return (
    <Section title="Socios de la cuenta" actions={
      <button type="button" className="secondary" aria-expanded={editing === 'new'} onClick={() => setEditing(editing === 'new' ? null : 'new')}>Sumar socio</button>
    }>
      {editing === 'new' && <div className="card">{form()}</div>}
      <ul className="list">
        {account.people.map((p) => (
          <li key={p.id}>
            <div className="row between">
              <div>
                <strong>{p.lastName}, {p.firstName}</strong> <span className={`tag ${p.status === 'ACTIVE' ? 'ok' : ''}`}>{PERSON_STATUS[p.status]}</span>
                <small>{p.categoryName} · {p.dni ? `DNI ${p.dni}` : 'Sin DNI'} · desde {day(p.joinedOn)}{p.leftOn && ` hasta ${day(p.leftOn)}`}</small>
              </div>
              {p.status !== 'INACTIVE' && (
                <div className="row">
                  <button type="button" className="link" aria-expanded={editing === p.id} onClick={() => setEditing(editing === p.id ? null : p.id)}>Editar</button>
                  <button type="button" className="link" disabled={busy}
                    onClick={() => void send(`/people/${p.id}`, 'PATCH', { status: p.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE' })}>
                    {p.status === 'ACTIVE' ? 'Suspender' : 'Reactivar'}
                  </button>
                  <Confirm label="Dar de baja" question="La baja es definitiva y conserva la historia." disabled={busy}
                    onConfirm={() => void send(`/people/${p.id}`, 'PATCH', { status: 'INACTIVE' })} />
                </div>
              )}
            </div>
            {editing === p.id && form(p)}
          </li>
        ))}
      </ul>
      {editing === null && <Notice>{error}</Notice>}
    </Section>
  );
}

export function Confirm({ label, question, disabled, onConfirm }: { label: string; question: string; disabled?: boolean; onConfirm: () => void }) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <button type="button" className="link" disabled={disabled} onClick={() => setAsking(true)}>{label}</button>;
  return (
    <span className="row">
      <small>{question}</small>
      <button type="button" disabled={disabled} onClick={() => { setAsking(false); onConfirm(); }}>{label}</button>
      <button type="button" className="link" onClick={() => setAsking(false)}>Cancelar</button>
    </span>
  );
}
