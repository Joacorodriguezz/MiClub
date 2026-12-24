import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { Field, Loaded, Money, Notice, Section, Table } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { FeePreview, Period } from '../shared/types/api';
import { day, periodName, today } from '../shared/utils/format';

const STATUS = { OPEN: 'Sin emitir', ISSUED: 'Emitido', CLOSED: 'Cerrado' };

export function PeriodsPage() {
  const query = useClubQuery<{ billingPeriods: Period[] }>('/billing-periods');
  const settings = useClubQuery<{ dueDay: number }>('/organization');
  const [selected, setSelected] = useState<string | null>(null);
  const [done, setDone] = useState('');
  return (
    <>
      <h1>Cuotas</h1>
      <Notice kind="ok">{done}</Notice>
      <Loaded query={query}>
        {({ billingPeriods }) => (
          <>
            {billingPeriods.length === 0 && <p className="empty">Todavía no hay períodos. Creá el del mes que querés cobrar.</p>}
            <ul className="list">
              {billingPeriods.map((p) => (
                <li key={p.id}>
                  <div className="row between">
                    <div><strong>{periodName(p)}</strong> <span className={`tag ${p.status === 'ISSUED' ? 'ok' : ''}`}>{STATUS[p.status]}</span><small>Vence el {day(p.dueDate)}</small></div>
                    {p.status !== 'CLOSED' && (
                      <button type="button" className={p.status === 'OPEN' ? undefined : 'link'} aria-expanded={selected === p.id}
                        onClick={() => { setDone(''); setSelected(selected === p.id ? null : p.id); }}>
                        {p.status === 'OPEN' ? 'Revisar y emitir' : 'Emitir cuentas que faltan'}
                      </button>
                    )}
                  </div>
                  {selected === p.id && <Issue period={p} issued={(text) => { setDone(text); setSelected(null); query.reload(); }} />}
                </li>
              ))}
            </ul>
          </>
        )}
      </Loaded>
      {settings.data && <NewPeriod dueDay={settings.data.dueDay} created={(id) => { query.reload(); setSelected(id); }} />}
    </>
  );
}

function Issue({ period, issued }: { period: Period; issued: (text: string) => void }) {
  const { api } = useClub();
  const query = useClubQuery<FeePreview>(`/billing-periods/${period.id}/preview`);
  const { run, busy, error } = useAction();
  return (
    <Loaded query={query}>
      {(p) => (
        <div className="card">
          {p.categoriesWithoutPrice.length > 0 && (
            <Notice>Falta el precio de {p.categoriesWithoutPrice.join(', ')}. <Link to="/categorias">Cargar precios</Link></Notice>
          )}
          <p>
            Se van a generar <strong>{p.items.length} cuotas</strong> por <Money cents={p.totalCents} strong />.
            {p.alreadyIssuedCount > 0 && ` Ya hay ${p.alreadyIssuedCount} emitidas, que no se duplican.`}
            {p.exemptCount > 0 && ` ${p.exemptCount} cuentas están exentas.`}
          </p>
          {p.joinedLaterCount > 0 && (
            <Notice kind="info">
              {p.joinedLaterCount} socios quedan afuera porque figuran con ingreso posterior a {periodName(period)}. Si no es así, corregí la fecha en su cuenta.
            </Notice>
          )}
          {p.items.length > 0 && (
            <details>
              <summary>Ver el detalle</summary>
              <Table caption="Cuotas a emitir" head={['Cuenta', 'Concepto', { label: 'Importe', money: true }]}>
                {p.items.slice(0, 500).map((i) => <tr key={i.accountId}><th scope="row">{i.accountName}</th><td>{i.concept}</td><td className="num"><Money cents={i.amountCents} /></td></tr>)}
              </Table>
              {p.items.length > 500 && <p className="muted">Se muestran las primeras 500.</p>}
            </details>
          )}
          <Notice>{error}</Notice>
          <div className="row">
            <button type="button" disabled={busy || p.items.length === 0 || p.categoriesWithoutPrice.length > 0} onClick={() => void run(async () => {
              const result = await api<{ createdCount: number; allocatedCount: number }>(`/billing-periods/${period.id}/issue`, {
                method: 'POST', body: { expectedTotalCents: p.totalCents },
              });
              issued(`Se emitieron ${result.createdCount} cuotas de ${periodName(period)}.${result.allocatedCount > 0 ? ` En ${result.allocatedCount} casos se usó el saldo a favor.` : ''}`);
            })}>Emitir {p.items.length} cuotas</button>
            {error && <button type="button" className="secondary" onClick={query.reload}>Actualizar resumen</button>}
          </div>
        </div>
      )}
    </Loaded>
  );
}

function NewPeriod({ dueDay, created }: { dueDay: number; created: (id: string) => void }) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  const [month, setMonth] = useState(today().slice(0, 7));
  const dueDate = `${month}-${String(dueDay).padStart(2, '0')}`;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const due = new FormData(event.currentTarget).get('dueDate');
    void run(async () => {
      const [year, number] = month.split('-').map(Number);
      const period = await api<Period>('/billing-periods', { method: 'POST', body: { year, month: number, dueDate: due } });
      created(period.id);
    });
  }
  return (
    <Section title="Período nuevo">
      <form className="inline" onSubmit={submit}>
        <Field label="Mes"><input type="month" required pattern="\d{4}-\d{2}" value={month} onChange={(e) => setMonth(e.target.value)} /></Field>
        <Field label="Vence"><input key={dueDate} name="dueDate" type="date" required defaultValue={dueDate} /></Field>
        <button disabled={busy}>Crear período</button>
        <Notice>{error}</Notice>
      </form>
    </Section>
  );
}
