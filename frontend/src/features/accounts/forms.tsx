import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Field, Money, Notice } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import type { Account, Statement } from '../../shared/types/api';
import { afterPayment, parsePesos, pesos, shortDay, today } from '../../shared/utils/format';
import { useClub } from '../auth/AuthContext';
import { useAccess } from '../permissions/AccessContext';

/** Motivo que se propone al anular un recargo que la API marcó para revisar. */
export const PAID_IN_TIME = 'La cuota se pagó en término';
const AMOUNT_HELP = 'Escribí el importe así: 15.000 o 15000,50';

export function AdjustForm({ charge: c, saved }: { charge: Statement['charges'][number]; saved: (message: string) => void }) {
  const { api } = useClub();
  const { can } = useAccess();
  const [type, setType] = useState<'DISCOUNT' | 'VOID'>(can('discounts.manage') ? 'DISCOUNT' : 'VOID');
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
          {can('discounts.manage') && <label><input type="radio" name="type" checked={type === 'DISCOUNT'} onChange={() => setType('DISCOUNT')} />Bonificar</label>}
          {can('payments.void') && !c.lateFee && <label><input type="radio" name="type" checked={type === 'VOID'} onChange={() => setType('VOID')} />Anular lo que falta</label>}
        </div>
      </fieldset>
      {type === 'VOID' && c.period && <p>Si la cuota tiene un recargo por mora, también se anula.</p>}
      {type === 'DISCOUNT' && <Field label="Importe a bonificar" hint="Puede ser una parte o todo lo que falta."><input name="amount" required inputMode="decimal" /></Field>}
      <Field label="Motivo" hint="Queda escrito en la cuenta."><input name="reason" required maxLength={1000} /></Field>
      <Notice>{error}</Notice>
      <div className="dialog-actions">
        <button className={type === 'VOID' ? 'danger' : undefined} disabled={busy}>{type === 'VOID' ? `Anular ${pesos(c.outstandingCents)}` : 'Bonificar'}</button>
      </div>
    </form>
  );
}

/**
 * Anular un recargo por mora. A diferencia de una cuota, se puede aunque ya esté pago: lo pagado pasa a lo que la familia
 * deba o queda para la próxima cuota. Los importes finales los dice la API.
 */
export function VoidLateFeeForm({ fee: f, reason, saved }: {
  fee: { chargeId: string; concept: string; paidCents: number; outstandingCents: number }; reason?: string; saved: (message: string) => void;
}) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  const amount = pesos(f.paidCents + f.outstandingCents);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const written = new FormData(event.currentTarget).get('reason');
    void run(async () => {
      const { releasedCents } = await api<{ releasedCents: number }>(`/charges/${f.chargeId}/adjustments`, { method: 'POST', body: { type: 'VOID', reason: written } });
      saved(`Se anuló el recargo de ${amount}.${releasedCents > 0 ? ` ${pesos(releasedCents)} que ya había pagado quedan a favor de la familia.` : ''}`);
    });
  }
  return (
    <form className="form" onSubmit={submit}>
      <p>{f.concept}</p>
      {f.outstandingCents > 0 && <p>La familia deja de deber <Money cents={f.outstandingCents} strong />.</p>}
      {f.paidCents > 0 && <p>Ya pagó <Money cents={f.paidCents} strong /> de este recargo. No se devuelve en plata: se descuenta de lo que deba o, si está al día, queda a favor para la próxima cuota.</p>}
      <p>La cuota no cambia, y no se le vuelve a poner recargo.</p>
      <Field label="Motivo" hint="Queda escrito en la cuenta."><input name="reason" required maxLength={1000} defaultValue={reason} /></Field>
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button className="danger" disabled={busy}>{busy ? 'Anulando…' : `Anular ${amount}`}</button></div>
    </form>
  );
}

export function ReversalForm({ accountId, payment: p, saved }: { accountId: string; payment: Statement['payments'][number]; saved: (message: string) => void }) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = new FormData(event.currentTarget).get('reason');
    void run(async () => {
      await api(`/accounts/${accountId}/payments/${p.id}/reversal`, { method: 'POST', body: { reason } });
      saved(`Se revirtió el pago de ${pesos(p.amountCents)}. La deuda se volvió a abrir.`);
    });
  }
  return (
    <form className="form" onSubmit={submit}>
      <p>El pago queda en la historia y la deuda se vuelve a abrir.</p>
      <Field label="Por qué se revierte"><input name="reason" required maxLength={1000} /></Field>
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button className="danger" disabled={busy}>{busy ? 'Revirtiendo…' : `Revertir ${pesos(p.amountCents)}`}</button></div>
    </form>
  );
}

export function PaymentForm({ account, statement: s, saved }: { account: Account; statement: Statement; saved: (message: ReactNode) => void }) {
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
      saved(<>Se registró el pago de {pesos(amountCents)} de {account.name}. <Link className="tap" to={`/pagos/${payment.id}/constancia`}>Ver el recibo</Link></>);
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
            <dt>{after.debtCents > 0 ? 'Va a quedar debiendo' : after.creditCents > 0 ? 'Queda para las próximas cuotas' : 'La cuenta queda'}</dt>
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

export function ChargeForm({ accountId, saved }: { accountId: string; saved: (message: string) => void }) {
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

export function ContactForm({ account, saved }: { account: Account; saved: (message: string) => void }) {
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

const PROMISE_DAYS = 90;

export function PromiseForm({ accountId, debtCents, saved }: { accountId: string; debtCents: number; saved: (message: string) => void }) {
  const { api } = useClub();
  const { run, busy, error, setError } = useAction();
  const requestId = useRef(crypto.randomUUID());
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const written = String(form.get('amount')).trim();
    const amountCents = written ? parsePesos(written) : undefined;
    if (amountCents === null || amountCents === 0) return setError(AMOUNT_HELP);
    const promisedOn = String(form.get('promisedOn'));
    void run(async () => {
      await api(`/accounts/${accountId}/promises`, { method: 'POST', body: { promisedOn, amountCents, note: form.get('note') || undefined, requestId: requestId.current } });
      saved(`Anotado: prometió pagar el ${shortDay(promisedOn)}. Si no paga, aparece en el inicio.`);
    });
  }
  return (
    <form className="form" onSubmit={submit}>
      <Field label="Qué día va a pagar"><input name="promisedOn" type="date" required min={today()} max={today(new Date(Date.now() + PROMISE_DAYS * 86_400_000))} /></Field>
      <Field label="Cuánto (opcional)" hint={`Vacío: todo lo que debe, ${pesos(debtCents)}.`}><input name="amount" inputMode="decimal" autoComplete="off" /></Field>
      <Field label="Nota (opcional)"><input name="note" maxLength={500} /></Field>
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy}>{busy ? 'Anotando…' : 'Anotar promesa'}</button></div>
    </form>
  );
}
