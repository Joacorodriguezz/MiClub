import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isOrganizationId, readApiUrl } from '../../shared/api/client';
import { Button, Card, DataTable, EmptyState, Field, Notice, StatusBadge, type Column, type StatusTone } from '../../shared/components';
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

  const empty = statement !== null && statement.charges.length === 0 && statement.payments.length === 0;
  const tone: StatusTone = !statement || empty ? 'neutral' : statement.status === 'UP_TO_DATE' ? 'ok' : 'bad';

  return (
    <section className="stack" aria-labelledby="cuenta-title">
      <h2 id="cuenta-title" className="section-title">Cuenta corriente</h2>
      <form className="lookup" onSubmit={search}>
        <Field
          label="Identificador de la cuenta"
          value={account}
          required
          autoComplete="off"
          spellCheck={false}
          errorId={error ? ERROR_ID : undefined}
          onChange={event => {
            active.current?.abort();
            setLoading(false);
            setError('');
            setStatement(null);
            setAccount(event.target.value);
          }}
        />
        <Button type="submit" disabled={loading}>Consultar cuenta</Button>
      </form>
      <p className="status-line" role="status">{loading ? 'Consultando la cuenta…' : ''}</p>
      {error && <Notice id={ERROR_ID}>{error}</Notice>}
      {statement && (
        <div className="stack">
          <section className={`marcador marcador--${tone}`} aria-labelledby="cuenta-estado">
            <div className="marcador__head">
              <h3 id="cuenta-estado">
                <StatusBadge tone={tone}>
                  {empty ? 'Sin movimientos para esta cuenta' : statement.status === 'UP_TO_DATE' ? 'Al día' : 'En mora'}
                </StatusBadge>
              </h3>
              <p className="marcador__currency">Importes en pesos argentinos (ARS)</p>
            </div>
            <dl className="marcador__totals">
              <div className="marcador__main">
                <dt>Deuda total</dt>
                <dd className="amount">{pesos(statement.totals.debtCents)}</dd>
              </div>
              <div>
                <dt>Vencido</dt>
                <dd className="amount">{pesos(statement.totals.overdueCents)}</dd>
              </div>
              <div>
                <dt>Saldo a favor</dt>
                <dd className="amount">{pesos(statement.totals.creditCents)}</dd>
              </div>
            </dl>
          </section>
          <Card title="Cargos">
            {charges.length === 0 ? (
              <EmptyState>Sin cargos registrados.</EmptyState>
            ) : (
              <DataTable caption="Cargos de la cuenta" columns={chargeColumns} rows={charges}
                rowKey={c => c.id} rowTone={c => (c.overdue ? 'bad' : undefined)} />
            )}
          </Card>
          <Card title="Pagos">
            {statement.payments.length === 0 ? (
              <EmptyState>Sin pagos registrados.</EmptyState>
            ) : (
              <DataTable caption="Pagos de la cuenta" columns={paymentColumns} rows={statement.payments}
                rowKey={p => p.id} />
            )}
          </Card>
        </div>
      )}
    </section>
  );
}

type Charge = Statement['charges'][number];
type Payment = Statement['payments'][number];

const chargeColumns: Column<Charge>[] = [
  { key: 'concepto', header: 'Concepto', render: c => c.concept },
  { key: 'vencimiento', header: 'Vencimiento', render: c => <span className="tabular">{dueDate(c.dueDate)}</span> },
  { key: 'estado', header: 'Estado', render: c => (c.overdue ? <StatusBadge tone="bad">Vencido</StatusBadge> : null) },
  { key: 'importe', header: 'Importe', align: 'end', render: c => <span className="amount">{pesos(c.amountCents)}</span> },
  { key: 'pendiente', header: 'Pendiente', align: 'end', render: c => <span className="amount">{pesos(c.outstandingCents)}</span> },
];

const paymentColumns: Column<Payment>[] = [
  { key: 'medio', header: 'Medio', render: p => methods[p.method] },
  { key: 'fecha', header: 'Fecha', render: p => <span className="tabular">{paymentDate.format(new Date(p.paidAt))}</span> },
  { key: 'recibido', header: 'Recibido', align: 'end', render: p => <span className="amount">{pesos(p.amountCents)}</span> },
  { key: 'aplicado', header: 'Aplicado', align: 'end', render: p => <span className="amount">{pesos(p.appliedCents)}</span> },
];
