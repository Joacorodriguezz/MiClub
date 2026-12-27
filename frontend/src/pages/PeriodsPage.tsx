import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { Dialog } from '../shared/components/Dialog';
import { Empty, PageHeader } from '../shared/components/layout';
import { Field, Loaded, Money, Notice, Section } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { FeePreview, Period } from '../shared/types/api';
import { capital, day, periodName, pesos, plural, today } from '../shared/utils/format';

const STATUS = { OPEN: 'Sin emitir', ISSUED: 'Emitida', CLOSED: 'Cerrada' };

export function PeriodsPage() {
  const query = useClubQuery<{ billingPeriods: Period[] }>('/billing-periods');
  const settings = useClubQuery<{ dueDay: number }>('/organization');
  const [selected, setSelected] = useState<Period | null>(null);
  const [done, setDone] = useState('');
  const review = (period: Period) => { setDone(''); setSelected(period); };
  // Falta el mes en curso: es lo primero. Si ya está, preparar el que viene queda al final.
  const prepared = query.data?.billingPeriods.some((p) => `${p.year}-${String(p.month).padStart(2, '0')}` === today().slice(0, 7)) ?? false;
  const newPeriod = settings.data && query.data ? (
    <NewPeriod key={query.data.billingPeriods.length} dueDay={settings.data.dueDay} periods={query.data.billingPeriods} created={(period) => { query.reload(); review(period); }} />
  ) : <Notice>{settings.error}</Notice>;
  return (
    <>
      <PageHeader title="Cuotas del mes" back={{ to: '/club', label: 'El club' }}>
        <p>Una vez por mes: abrís el mes, revisás a quiénes se les cobra y emitís.</p>
      </PageHeader>
      <Notice kind="ok">{done && <>{done} <Link to="/deudores">Ver deudores</Link></>}</Notice>
      {!prepared && newPeriod}
      <Section title="Meses">
        <Loaded query={query}>
          {({ billingPeriods }) => billingPeriods.length === 0 ? <Empty title="Todavía no hay cuotas">Empezá por el mes que querés cobrar. Abrirlo no le cobra a nadie.</Empty> : (
            <ul className="rows">
              {billingPeriods.map((p) => (
                <li key={p.id} className="line">
                  <div><b>{capital(periodName(p))}</b>{p.status !== 'ISSUED' && <> <span className="tag">{STATUS[p.status]}</span></>}<small>{p.dueDate < today() ? 'Venció' : 'Vence'} el {day(p.dueDate)}</small></div>
                  {p.status !== 'CLOSED' && (
                    <button type="button" className={p.status === 'OPEN' ? undefined : 'link'} onClick={() => review(p)}>
                      {p.status === 'OPEN' ? 'Revisar y emitir' : 'Emitir las que faltan'}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Loaded>
      </Section>
      {prepared && <div className="section">{newPeriod}</div>}
      {selected && (
        <Dialog title={`Emitir cuota de ${periodName(selected)}`} onClose={() => setSelected(null)}>
          <Issue period={selected} issued={(text) => { setDone(text); setSelected(null); query.reload(); }} />
        </Dialog>
      )}
    </>
  );
}

function Issue({ period, issued }: { period: Period; issued: (text: string) => void }) {
  const { api } = useClub();
  const query = useClubQuery<FeePreview>(`/billing-periods/${period.id}/preview`);
  const { run, busy, error } = useAction();
  const [shown, setShown] = useState(30);
  return (
    <Loaded query={query}>
      {(p) => {
        const count = plural(p.items.length, 'cuota', 'cuotas');
        // Lo que se confirma es lo que van a pagar: el precio menos los descuentos.
        const toCollect = p.netCents ?? p.totalCents;
        const missing = p.categoriesWithoutPrice.map((name) => name.replace(' · ', ', '));
        return (
          <>
            {p.items.length > 0 ? (
              <>
                <p>Se van a generar <strong>{count}</strong> por</p>
                <p><Money cents={toCollect} big /></p>
                {(p.discountCents ?? 0) > 0 && <p>Ya con {pesos(p.discountCents!)} de descuentos y becas.</p>}
                <p>{period.dueDate < today() ? 'Vencieron' : 'Vencen'} el {day(period.dueDate)}.</p>
              </>
            ) : missing.length === 0 && <p><strong>No hay cuotas para generar en este mes.</strong></p>}
            {missing.length > 0 && (
              <Notice>Antes de emitir falta el precio de:
                <ul>{missing.map((name) => <li key={name}>{name}</li>)}</ul>
                <Link to={p.items.some((i) => i.key) || missing.some((name) => name.includes(', ')) ? '/disciplinas' : '/categorias'}>Cargar precios</Link>
              </Notice>
            )}
            {p.alreadyIssuedCount > 0 && <p>Ya emitidas, no se duplican: {p.alreadyIssuedCount.toLocaleString('es-AR')}.</p>}
            {p.exemptCount > 0 && <p>No pagan cuota: {p.exemptCount.toLocaleString('es-AR')}.</p>}
            {p.joinedLaterCount > 0 && (
              <Notice kind="info">
                {p.joinedLaterCount} {p.joinedLaterCount === 1 ? 'socio queda' : 'socios quedan'} afuera por tener fecha de ingreso posterior a {periodName(period)}. Si no es así, corregí la fecha en su cuenta.
              </Notice>
            )}
            {p.items.length > 0 && (
              <details>
                <summary>Ver a quiénes y cuánto</summary>
                <ul className="rows">
                  {p.items.slice(0, shown).map((i) => (
                    <li key={i.key ?? i.accountId} className="line price-line">
                      <div><b>{i.personName ?? i.accountName}</b><small>{i.concept}{i.discounts && i.discounts.length > 0 && `. ${i.discounts.map((d) => d.reason).join(', ')}`}</small></div>
                      <Money cents={i.netCents ?? i.amountCents} />
                    </li>
                  ))}
                </ul>
                {p.items.length > shown && <p><button type="button" className="secondary" onClick={() => setShown(shown + 100)}>Ver más</button></p>}
              </details>
            )}
            <Notice>{error}</Notice>
            <div className="dialog-actions">
              {error && <button type="button" className="secondary" onClick={query.reload}>Actualizar resumen</button>}
              {p.items.length > 0 && (
                <button type="button" disabled={busy || p.categoriesWithoutPrice.length > 0} onClick={() => void run(async () => {
                  const result = await api<{ createdCount: number; allocatedCount: number }>(`/billing-periods/${period.id}/issue`, {
                    method: 'POST', body: { expectedTotalCents: p.totalCents },
                  });
                  issued(`Se emitieron ${plural(result.createdCount, 'cuota', 'cuotas')} de ${periodName(period)}.${result.allocatedCount > 0 ? ` En ${result.allocatedCount} casos se usó el saldo a favor.` : ''}`);
                })}>{busy ? 'Emitiendo…' : `Emitir ${count} por ${pesos(toCollect)}`}</button>
              )}
            </div>
          </>
        );
      }}
    </Loaded>
  );
}

/** Propone el mes en curso o, si ya está abierto, el primero que falte después. */
function nextMonth(periods: Period[]): string {
  const [year, month] = today().split('-').map(Number) as [number, number];
  for (let index = year * 12 + month - 1; ; index += 1) {
    const candidate = { year: Math.floor(index / 12), month: (index % 12) + 1 };
    if (!periods.some((p) => p.year === candidate.year && p.month === candidate.month)) {
      return `${candidate.year}-${String(candidate.month).padStart(2, '0')}`;
    }
  }
}

function NewPeriod({ dueDay, periods, created }: { dueDay: number; periods: Period[]; created: (period: Period) => void }) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  const [month, setMonth] = useState(() => nextMonth(periods));
  const dueDate = `${month}-${String(dueDay).padStart(2, '0')}`;
  const [year, number] = month.split('-').map(Number) as [number, number];
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const due = new FormData(event.currentTarget).get('dueDate');
    void run(async () => {
      created(await api<Period>('/billing-periods', { method: 'POST', body: { year, month: number, dueDate: due } }));
    });
  }
  return (
    <section className="sheet" aria-labelledby="abrir-mes">
      <h2 id="abrir-mes" style={{ marginBottom: 'var(--e3)' }}>{periods.length === 0 ? 'Preparar el primer mes' : 'Preparar otro mes'}</h2>
      <form className="inline" onSubmit={submit}>
        <Field label="Mes"><input type="month" required pattern="\d{4}-\d{2}" value={month} onChange={(e) => setMonth(e.target.value)} /></Field>
        <Field label="Vence"><input key={dueDate} name="dueDate" type="date" required defaultValue={dueDate} /></Field>
        <button className={periods.length > 0 ? 'secondary' : undefined} disabled={busy}>{number ? `Preparar ${periodName({ year, month: number })}` : 'Preparar mes'}</button>
        <Notice>{error}</Notice>
      </form>
    </section>
  );
}
