import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { useAccess } from '../features/permissions/AccessContext';
import { PersonAccess } from '../features/invitations/PersonAccess';
import { PersonFields, readPerson } from '../features/people/PersonFields';
import { Confirm, Dialog } from '../shared/components/Dialog';
import { Done, Empty, PageHeader } from '../shared/components/layout';
import { Field, Loaded, Loading, Money, Notice, Section, Stub, type Tone } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { Account, Category, CollectionMessage, Person, Statement } from '../shared/types/api';
import { afterPayment, day, METHODS, moment, parsePesos, pesos, today } from '../shared/utils/format';

const CHARGE_STATUS = { PENDING: 'Pendiente', PARTIAL: 'Pagado en parte', PAID: 'Pagado', VOIDED: 'Anulado', WAIVED: 'Bonificado' };
const PERSON_STATUS = { ACTIVE: 'Activo', SUSPENDED: 'Suspendido', INACTIVE: 'Baja' };
const AMOUNT_HELP = 'Escribí el importe así: 15.000 o 15000,50';
const RECENT = 12;

export function AccountPage() {
  const { id = '' } = useParams();
  const { can, label } = useAccess();
  const account = useClubQuery<Account>(`/accounts/${id}`);
  // El estado de cuenta es plata: sin «Ver deudas y pagos» ni se pide.
  const money = can('finance.view');
  const statement = useClubQuery<Statement>(money ? `/accounts/${id}/statement` : null);
  const [panel, setPanel] = useState<'pay' | 'charge' | 'edit' | null>(null);
  const [done, setDone] = useState<ReactNode>(null);
  const open = (name: typeof panel) => () => { setDone(null); setPanel(name); };
  const close = () => setPanel(null);
  const saved = (message: ReactNode = null) => {
    setPanel(null);
    setDone(message);
    account.reload();
    statement.reload();
  };
  return (
    <Loaded query={account}>
      {(a) => (
        <>
          <PageHeader title={a.name} back={{ to: '/cuentas', label: 'Socios' }} actions={<>
            {can('payments.record') && <button type="button" onClick={open('pay')}>Registrar pago</button>}
            {can('billing.issue') && <button type="button" className="secondary" onClick={open('charge')}>Agregar cargo</button>}
            {can('members.edit') && <button type="button" className="secondary" onClick={open('edit')}>Editar contacto</button>}
          </>}>
            <p>{[a.phone, a.email].filter(Boolean).join(', ') || 'Sin datos de contacto'}</p>
          </PageHeader>
          <Done>{done}</Done>
          {panel === 'pay' && (
            <Dialog title="Registrar pago" onClose={close}>
              {statement.data ? <PaymentForm account={a} statement={statement.data} saved={saved} /> : statement.error ? <Notice>{statement.error}</Notice> : <Loading />}
            </Dialog>
          )}
          {panel === 'charge' && <Dialog title="Agregar cargo" onClose={close}><ChargeForm accountId={id} saved={saved} /></Dialog>}
          {panel === 'edit' && <Dialog title="Editar contacto" onClose={close}><ContactForm account={a} saved={saved} /></Dialog>}
          {money ? <Loaded query={statement}>{(s) => <StatementView accountId={id} statement={s} saved={saved} />}</Loaded>
            : <Notice kind="info">Para ver las deudas y los pagos de esta cuenta te falta el permiso «{label('finance.view')}».</Notice>}
          <People account={a} saved={saved} />
        </>
      )}
    </Loaded>
  );
}

function StatementView({ accountId, statement: s, saved }: { accountId: string; statement: Statement; saved: (message?: ReactNode) => void }) {
  const [all, setAll] = useState(false);
  const { can } = useAccess();
  const { debtCents, overdueCents, creditCents } = s.totals;
  const [label, tone]: [string, Tone] = overdueCents > 0 ? ['En mora', 'bad'] : debtCents > 0 ? ['Por vencer', 'wait'] : ['Al día', 'ok'];
  const charges = [...s.charges].reverse();
  return (
    <>
      <section className="ticket balance" aria-label="Estado de la cuenta">
        <span className={`stub ${tone}`}><b>{label}</b></span>
        <div className="ticket-body">
          <div>
            <p className="muted">{debtCents > 0 ? 'Debe' : creditCents > 0 ? 'Tiene a favor' : 'No debe nada'}</p>
            <p><Money cents={debtCents > 0 ? debtCents : creditCents} big /></p>
            {overdueCents > 0 && overdueCents < debtCents && <p><Money cents={overdueCents} strong /> ya vencidos</p>}
            {debtCents > 0 && creditCents > 0 && <p>Además tiene <Money cents={creditCents} /> a favor</p>}
          </div>
          {debtCents > 0 && can('debtors.notify') && <ShareLink accountId={accountId} />}
        </div>
      </section>
      <Section title="Cargos">
        {charges.length === 0 ? <Empty title="Sin cargos">Las cuotas aparecen acá cuando emitís el período.</Empty> : (
          <>
            <ul className="tickets">{(all ? charges : charges.slice(0, RECENT)).map((c) => <ChargeRow key={c.id} charge={c} saved={saved} />)}</ul>
            {!all && charges.length > RECENT && <button type="button" className="link" onClick={() => setAll(true)}>Ver los {charges.length - RECENT} anteriores</button>}
          </>
        )}
      </Section>
      <Section title="Pagos">
        {s.payments.length === 0 ? <Empty title="Sin pagos">Cuando registres uno o paguen por link, queda acá con su constancia.</Empty> : (
          <ul className="rows">
            {[...s.payments].reverse().map((p) => <PaymentRow key={p.id} accountId={accountId} payment={p} saved={saved} />)}
          </ul>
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
  return (
    <div>
      <button type="button" className="secondary" disabled={busy} onClick={() => void run(async () => {
        const { messages } = await api<{ messages: CollectionMessage[] }>('/collection-messages', { method: 'POST', body: { accountIds: [accountId] } });
        setCopied(false);
        setMessage(messages[0] ?? null);
      })}>{busy ? 'Preparando…' : 'Mandar recordatorio'}</button>
      <Notice>{error}</Notice>
      {message && (
        <Dialog small title="Recordatorio de pago" onClose={() => setMessage(null)}>
          <p className="muted">Así va a quedar el mensaje:</p>
          <p className="quote">{message.message}</p>
          {!message.whatsappUrl && <Notice kind="info">Falta un teléfono con código de área. Copiá el mensaje y mandalo por donde quieras.</Notice>}
          {!message.link && <Notice kind="info">El mensaje va sin link: el cobro online no está configurado.</Notice>}
          <div className="dialog-actions">
            <button type="button" className="secondary" onClick={() => void navigator.clipboard.writeText(message.message).then(() => setCopied(true))}>
              {copied ? 'Copiado' : 'Copiar mensaje'}
            </button>
            {message.whatsappUrl && <a className="button" href={message.whatsappUrl} target="_blank" rel="noreferrer">Abrir WhatsApp</a>}
          </div>
        </Dialog>
      )}
    </div>
  );
}

function ChargeRow({ charge: c, saved }: { charge: Statement['charges'][number]; saved: (message?: ReactNode) => void }) {
  const [open, setOpen] = useState(false);
  const { can } = useAccess();
  const [year, month] = c.dueDate.split('-').map(Number) as [number, number];
  const tone: Tone = c.overdue ? 'bad' : c.status === 'PAID' ? 'ok' : c.outstandingCents > 0 ? 'wait' : 'plain';
  const partial = c.outstandingCents > 0 && c.outstandingCents < c.amountCents;
  return (
    <li className={c.status === 'VOIDED' ? 'ticket charge voided' : 'ticket charge'}>
      <Stub year={year} month={month} tone={tone} />
      <div className="ticket-body">
        <div>
          <strong>{c.concept}</strong>
          <small>{c.dueDate < today() ? 'Venció' : 'Vence'} el {day(c.dueDate)}</small>
          {c.adjustments.map((a, i) => (
            <small key={i}>{a.type === 'VOID' ? 'Anulado' : 'Bonificación'} {pesos(a.amountCents)}: {a.reason}</small>
          ))}
        </div>
        <div className="amounts">
          <Money cents={c.outstandingCents > 0 ? c.outstandingCents : c.amountCents} strong />
          {partial ? <small className="partial">Falta pagar, de {pesos(c.amountCents)}</small> : <small>{c.overdue ? 'Vencido' : CHARGE_STATUS[c.status]}</small>}
        </div>
        <div className="act">
          {c.outstandingCents > 0 && can(['payments.void', 'discounts.manage']) && <button type="button" className="link" onClick={() => setOpen(true)}>Bonificar o anular</button>}
        </div>
      </div>
      {open && <Dialog small title={c.concept} onClose={() => setOpen(false)}><AdjustForm charge={c} saved={(message) => { setOpen(false); saved(message); }} /></Dialog>}
    </li>
  );
}

function AdjustForm({ charge: c, saved }: { charge: Statement['charges'][number]; saved: (message: string) => void }) {
  const { api } = useClub();
  const { can } = useAccess();
  const canDiscount = can('discounts.manage');
  const canVoid = can('payments.void');
  const [type, setType] = useState<'DISCOUNT' | 'VOID'>(canDiscount ? 'DISCOUNT' : 'VOID');
  const { run, busy, error, setError } = useAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const amountCents = type === 'VOID' ? undefined : parsePesos(String(form.get('amount')));
    if (amountCents === null) return setError(AMOUNT_HELP);
    void run(async () => {
      await api(`/charges/${c.id}/adjustments`, { method: 'POST', body: { type, amountCents, reason: form.get('reason') } });
      saved(type === 'VOID' ? `Se anuló lo que faltaba pagar de ${c.concept}.` : `Se bonificaron ${pesos(amountCents!)} de ${c.concept}.`);
    });
  }
  return (
    <form className="form" onSubmit={submit}>
      <p>Faltan pagar <Money cents={c.outstandingCents} strong />.</p>
      <fieldset>
        <legend>Qué querés hacer</legend>
        <div className="segments">
          {canDiscount && <label><input type="radio" name="type" checked={type === 'DISCOUNT'} onChange={() => setType('DISCOUNT')} />Bonificar</label>}
          {canVoid && <label><input type="radio" name="type" checked={type === 'VOID'} onChange={() => setType('VOID')} />Anular lo que falta</label>}
        </div>
      </fieldset>
      {type === 'DISCOUNT' && <Field label="Importe a bonificar" hint="Puede ser una parte o todo lo que falta."><input name="amount" required inputMode="decimal" /></Field>}
      <Field label="Motivo" hint="Queda escrito en la cuenta."><input name="reason" required maxLength={1000} /></Field>
      <Notice>{error}</Notice>
      <div className="dialog-actions">
        <button className={type === 'VOID' ? 'danger' : undefined} disabled={busy}>{type === 'VOID' ? `Anular ${pesos(c.outstandingCents)}` : 'Bonificar'}</button>
      </div>
    </form>
  );
}

function PaymentRow({ accountId, payment: p, saved }: { accountId: string; payment: Statement['payments'][number]; saved: (message?: ReactNode) => void }) {
  const { api } = useClub();
  const [open, setOpen] = useState(false);
  const { can } = useAccess();
  const { run, busy, error } = useAction();
  const detail = p.reversal ? `Revertido: ${p.reversal.reason}` : p.amountCents > p.appliedCents ? `${pesos(p.amountCents - p.appliedCents)} a favor` : 'Aplicado a cuotas';
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = new FormData(event.currentTarget).get('reason');
    void run(async () => {
      await api(`/accounts/${accountId}/payments/${p.id}/reversal`, { method: 'POST', body: { reason } });
      setOpen(false);
      saved(`Se revirtió el pago de ${pesos(p.amountCents)}. La deuda se volvió a abrir.`);
    });
  }
  return (
    <li className={p.reversal ? 'debtor payment voided' : 'debtor payment'}>
      <div><strong>{METHODS[p.method]}</strong><small>{moment(p.paidAt)}. {detail}</small></div>
      <Money cents={p.amountCents} strong />
      <div>
        <div className="row">
          <Link to={`/pagos/${p.id}/constancia`}>Constancia</Link>
          {!p.reversal && p.method !== 'MERCADO_PAGO' && can('payments.void') && <button type="button" className="link" onClick={() => setOpen(true)}>Revertir</button>}
        </div>
        {open && (
          <Dialog small title="Revertir pago" onClose={() => setOpen(false)}>
            <form className="form" onSubmit={submit}>
              <p>Vas a revertir el pago de <Money cents={p.amountCents} strong /> del {moment(p.paidAt)}. El pago queda en la historia y la deuda se vuelve a abrir.</p>
              <Field label="Por qué se revierte"><input name="reason" required maxLength={1000} /></Field>
              <Notice>{error}</Notice>
              <div className="dialog-actions">
                <button type="button" className="secondary" onClick={() => setOpen(false)}>Cancelar</button>
                <button className="danger" disabled={busy}>{busy ? 'Revirtiendo…' : `Revertir ${pesos(p.amountCents)}`}</button>
              </div>
            </form>
          </Dialog>
        )}
      </div>
    </li>
  );
}

function PaymentForm({ account, statement: s, saved }: { account: Account; statement: Statement; saved: (message: ReactNode) => void }) {
  const { api } = useClub();
  const { run, busy, error, setError } = useAction();
  // Una clave por formulario: reintentar tras un corte no registra el pago dos veces.
  const key = useRef(crypto.randomUUID());
  const open = s.charges.filter((c) => c.outstandingCents > 0);
  const { debtCents, creditCents } = s.totals;
  const written = (cents: number) => pesos(cents).slice(2);
  const [amount, setAmount] = useState(debtCents > 0 ? written(debtCents) : '');
  const amountCents = parsePesos(amount);
  const after = amountCents ? afterPayment(debtCents, creditCents, amountCents) : null;
  const oldest = open[0];
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (!amountCents) return setError(AMOUNT_HELP);
    const date = String(form.get('paidOn'));
    void run(async () => {
      const { payment } = await api<{ payment: { id: string } }>(`/accounts/${account.id}/payments`, {
        method: 'POST', headers: { 'Idempotency-Key': key.current },
        body: {
          amountCents, method: form.get('method'), externalReference: form.get('reference'), notes: form.get('notes'),
          chargeId: form.get('chargeId') || undefined,
          paidAt: date === today() ? undefined : `${date}T12:00:00-03:00`,
        },
      });
      saved(<>Se registró el pago de {pesos(amountCents)} de {account.name}. <Link to={`/pagos/${payment.id}/constancia`}>Ver constancia</Link></>);
    });
  }
  return (
    <form className="form" onSubmit={submit}>
      <div>
        <Field label="Importe que recibiste"><input className="amount" required inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => { setAmount(e.target.value); setError(''); }} /></Field>
        {open.length > 1 && oldest && (
          <div className="results">
            <button type="button" className="secondary" onClick={() => setAmount(written(debtCents))}>Toda la deuda</button>
            <button type="button" className="secondary" onClick={() => setAmount(written(oldest.outstandingCents))}>Solo {oldest.concept}</button>
          </div>
        )}
      </div>
      <fieldset>
        <legend>Cómo pagó</legend>
        <div className="segments">
          <label><input type="radio" name="method" value="CASH" defaultChecked />Efectivo</label>
          <label><input type="radio" name="method" value="TRANSFER" />Transferencia</label>
          <label><input type="radio" name="method" value="OTHER" />Otro</label>
        </div>
      </fieldset>
      <Field label="Fecha"><input name="paidOn" type="date" required max={today()} defaultValue={today()} /></Field>
      <details>
        <summary>Más datos (opcional)</summary>
        <div className="grid">
          <Field label="Aplicar a">
            <select name="chargeId"><option value="">Lo más viejo primero</option>{open.map((c) => <option key={c.id} value={c.id}>{c.concept}</option>)}</select>
          </Field>
          <Field label="Número de comprobante"><input name="reference" maxLength={200} /></Field>
          <Field label="Nota"><input name="notes" maxLength={1000} /></Field>
        </div>
      </details>
      {after && amountCents && (
        <dl className="sum">
          <div><dt>Debe hoy</dt><dd><Money cents={debtCents} /></dd></div>
          <div><dt>Este pago</dt><dd><Money cents={amountCents} /></dd></div>
          <div>
            <dt>{after.debtCents > 0 ? 'Va a quedar debiendo' : after.creditCents > 0 ? 'Va a quedar a favor' : 'La cuenta queda'}</dt>
            <dd>{after.debtCents > 0 ? <Money cents={after.debtCents} /> : after.creditCents > 0 ? <Money cents={after.creditCents} /> : 'sin deuda'}</dd>
          </div>
        </dl>
      )}
      <Notice>{error}</Notice>
      <div className="dialog-actions">
        <button disabled={busy}>{busy ? 'Registrando…' : amountCents ? `Registrar ${pesos(amountCents)}` : 'Registrar pago'}</button>
      </div>
    </form>
  );
}

function ChargeForm({ accountId, saved }: { accountId: string; saved: (message: string) => void }) {
  const { api } = useClub();
  const { run, busy, error, setError } = useAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const amountCents = parsePesos(String(form.get('amount')));
    if (!amountCents) return setError(AMOUNT_HELP);
    void run(async () => {
      await api(`/accounts/${accountId}/charges`, {
        method: 'POST', body: { type: form.get('type'), concept: form.get('concept'), amountCents, dueDate: form.get('dueDate') },
      });
      saved(`Se agregó el cargo de ${pesos(amountCents)}.`);
    });
  }
  return (
    <form className="form" onSubmit={submit}>
      <p className="muted">Para algo que se cobra aparte de la cuota del mes.</p>
      <div className="grid">
        <Field label="Concepto"><input name="concept" required maxLength={200} placeholder="Ej.: Matrícula 2027" /></Field>
        <Field label="Tipo"><select name="type"><option value="EXTRAORDINARY">Cuota extraordinaria</option><option value="REGISTRATION">Matrícula</option></select></Field>
        <Field label="Importe"><input name="amount" required inputMode="decimal" /></Field>
        <Field label="Vence"><input name="dueDate" type="date" required defaultValue={today()} /></Field>
      </div>
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy}>Agregar cargo</button></div>
    </form>
  );
}

function ContactForm({ account, saved }: { account: Account; saved: (message: string) => void }) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    void run(async () => {
      await api(`/accounts/${account.id}`, { method: 'PATCH', body });
      saved('Contacto guardado.');
    });
  }
  return (
    <form className="form" onSubmit={submit}>
      <Field label="Nombre de la cuenta"><input name="name" required maxLength={200} defaultValue={account.name} /></Field>
      <div className="grid">
        <Field label="Teléfono" hint="Con código de área, para WhatsApp."><input name="phone" type="tel" maxLength={50} defaultValue={account.phone ?? ''} /></Field>
        <Field label="Email"><input name="email" type="email" maxLength={200} defaultValue={account.email ?? ''} /></Field>
      </div>
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy}>Guardar contacto</button></div>
    </form>
  );
}

function People({ account, saved }: { account: Account; saved: (message?: ReactNode) => void }) {
  const { api } = useClub();
  const { can } = useAccess();
  const edit_ = can('members.edit');
  const categories = useClubQuery<{ categories: Category[] }>('/categories');
  const [editing, setEditing] = useState<Person | 'new' | null>(null);
  const [access, setAccess] = useState<Person | null>(null);
  const { run, busy, error, setError } = useAction();
  const edit = (target: typeof editing) => { setError(''); setEditing(target); };
  const send = (path: string, method: 'POST' | 'PATCH', body: unknown) => run(async () => {
    await api(path, { method, body });
    setEditing(null);
    saved();
  });
  const person = editing === 'new' || editing === null ? undefined : editing;
  return (
    <Section title="Socios de la cuenta" actions={edit_ ? <button type="button" className="secondary" onClick={() => edit('new')}>Sumar socio</button> : undefined}>
      <ul className="rows">
        {account.people.map((p) => (
          <li key={p.id} className="line">
            <div>
              <strong>{p.lastName}, {p.firstName}</strong> <span className={`tag ${p.status === 'ACTIVE' ? 'ok' : p.status === 'SUSPENDED' ? 'wait' : ''}`}>{PERSON_STATUS[p.status]}</span>
              <small>{p.categoryName}, {p.dni ? `DNI ${p.dni}` : 'sin DNI'}, desde el {day(p.joinedOn)}{p.leftOn && ` hasta el ${day(p.leftOn)}`}</small>
            </div>
            {p.status !== 'INACTIVE' && (
              <div className="row">
                {edit_ && <button type="button" className="link" onClick={() => edit(p)}>Editar</button>}
                {can('people.invite') && <button type="button" className="link" onClick={() => setAccess(p)}>Acceso del socio</button>}
                {edit_ && <button type="button" className="link" disabled={busy}
                  onClick={() => void send(`/people/${p.id}`, 'PATCH', { status: p.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE' })}>
                  {p.status === 'ACTIVE' ? 'Suspender' : 'Reactivar'}
                </button>}
                {edit_ && <Confirm label="Dar de baja" title={`Dar de baja a ${p.firstName} ${p.lastName}`} question="La baja es definitiva. Su historia y sus deudas se conservan." disabled={busy}
                  onConfirm={() => void send(`/people/${p.id}`, 'PATCH', { status: 'INACTIVE' })} />}
              </div>
            )}
          </li>
        ))}
      </ul>
      {editing === null && <Notice>{error}</Notice>}
      {access && (
        <Dialog title={`Acceso de ${access.firstName} a sus cuotas`} onClose={() => setAccess(null)}>
          <PersonAccess personId={access.id} />
        </Dialog>
      )}
      {editing !== null && (
        <Dialog title={person ? 'Editar socio' : 'Sumar socio a la cuenta'} onClose={() => setEditing(null)}>
          {!categories.data ? categories.error ? <Notice>{categories.error}</Notice> : <Loading /> : (
            <form className="form" onSubmit={(event) => {
              event.preventDefault();
              const body = readPerson(new FormData(event.currentTarget));
              void (person ? send(`/people/${person.id}`, 'PATCH', body) : send(`/accounts/${account.id}/people`, 'POST', body));
            }}>
              <PersonFields categories={categories.data.categories} person={person} />
              <Notice>{error}</Notice>
              <div className="dialog-actions"><button disabled={busy}>Guardar socio</button></div>
            </form>
          )}
        </Dialog>
      )}
    </Section>
  );
}
