import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isOrganizationId, readApiUrl } from '../../shared/api/client';
import { dueDate, isStatement, methods, pesos, type Statement } from './statement';

const paymentDate = new Intl.DateTimeFormat('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' });
const ERROR_ID = 'cuenta-error';

export function AccountStatement({ club, userId, auth }: { club: string; userId: string; auth: SupabaseClient }) {
  const [account, setAccount] = useState('');
  const [statement, setStatement] = useState<Statement | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  async function search(event: FormEvent) {
    event.preventDefault();
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    const id = account.trim().toLowerCase();
    setStatement(null);
    if (!isOrganizationId(id)) {
      setError('El identificador de la cuenta no es válido. Revisalo y volvé a intentar.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const { data } = await auth.auth.getSession();
      if (!data.session || data.session.user.id !== userId) throw new Error();
      const base = readApiUrl();
      if (!base) throw new Error();
      const response = await fetch(base + '/api/v1/accounts/' + id + '/statement', {
        signal: request.signal, cache: 'no-store', redirect: 'error',
        headers: { Authorization: 'Bearer ' + data.session.access_token, 'X-Organization-Id': club, Accept: 'application/json' },
      });
      if (request.signal.aborted) return;
      if (!response.ok) {
        setError(response.status === 401 || response.status === 403
          ? 'No tenés acceso a las cuentas de este club. Si creés que es un error, consultá con MiClub.'
          : response.status === 404 ? 'No encontramos esa cuenta en el club.'
          : 'No pudimos consultar la cuenta. Volvé a intentar en unos minutos.');
        return;
      }
      const body: unknown = await response.json();
      if (request.signal.aborted) return;
      if (!isStatement(body, id)) throw new Error();
      setStatement(body);
    } catch {
      if (!request.signal.aborted) {
        setError('No pudimos obtener la cuenta corriente. Revisá tu conexión y volvé a intentar.');
      }
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }

  // Los cargos se muestran del más antiguo al más nuevo. El orden es solo de presentación:
  // el estado "vencido" lo decide el servidor (`overdue`).
  const charges = statement ? [...statement.charges].sort((a, b) => a.dueDate.localeCompare(b.dueDate)) : [];

  return <section className="checks" aria-labelledby="cuenta-title">
    <h2 id="cuenta-title">Cuenta corriente</h2>
    <form className="form" onSubmit={search}>
      <label>Identificador de la cuenta
        <input value={account} required autoComplete="off" spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? ERROR_ID : undefined}
          onChange={event => {
            active.current?.abort();
            setLoading(false);
            setError('');
            setStatement(null);
            setAccount(event.target.value);
          }} />
      </label>
      <button disabled={loading}>Consultar cuenta</button>
    </form>
    <p role="status">{loading ? 'Consultando la cuenta…' : ''}</p>
    {error && <p id={ERROR_ID} className="banner" role="alert">{error}</p>}
    {statement && <div className="checks">
      <div className="card">
        <h3>{statement.charges.length === 0 && statement.payments.length === 0
          ? 'Sin movimientos para esta cuenta' : statement.status === 'UP_TO_DATE' ? 'Al día' : 'En mora'}</h3>
        <p>Importes en pesos argentinos (ARS)</p>
        <dl><dt>Deuda total</dt><dd className="amount">{pesos(statement.totals.debtCents)}</dd>
          <dt>Vencido</dt><dd className="amount">{pesos(statement.totals.overdueCents)}</dd>
          <dt>Saldo a favor</dt><dd className="amount">{pesos(statement.totals.creditCents)}</dd></dl>
      </div>
      <div className="card"><h3>Cargos</h3>
        {!charges.length && <p>Sin cargos registrados.</p>}
        {charges.map(c => <div key={c.id} className="movement"><h4>{c.concept}</h4>
          <p>Vencimiento {dueDate(c.dueDate)} {c.overdue && <span className="pill bad">Vencido</span>}</p>
          <p>Importe <span className="amount">{pesos(c.amountCents)}</span> · Pendiente <span className="amount">{pesos(c.outstandingCents)}</span></p></div>)}
      </div>
      <div className="card"><h3>Pagos</h3>
        {!statement.payments.length && <p>Sin pagos registrados.</p>}
        {statement.payments.map(p => <div key={p.id} className="movement"><h4>{methods[p.method]} · {paymentDate.format(new Date(p.paidAt))}</h4>
          <p>Recibido <span className="amount">{pesos(p.amountCents)}</span> · Aplicado <span className="amount">{pesos(p.appliedCents)}</span></p></div>)}
      </div>
    </div>}
  </section>;
}
