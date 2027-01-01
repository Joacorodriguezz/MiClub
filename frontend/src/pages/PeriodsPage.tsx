import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { Dialog } from '../shared/components/Dialog';
import { Empty, MORE, PageHeader } from '../shared/components/layout';
import { Field, Loaded, Money, Notice, Table } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { FeePreview, Period, PeriodRow } from '../shared/types/api';
import { capital, day, periodName, pesos, plural, today } from '../shared/utils/format';

export function PeriodsPage() {
  const query = useClubQuery<{ billingPeriods: PeriodRow[] }>('/billing-periods');
  // Llega después de la lista: hay que recorrer el padrón mes por mes.
  const incomplete = useClubQuery<{ incomplete: { id: string; missingCount: number }[] }>('/billing-periods/incomplete');
  const settings = useClubQuery<{ dueDay: number }>('/organization');
  const auto = useClubQuery<AutoStatus>('/billing-periods/auto');
  const [selected, setSelected] = useState<Period | null>(null);
  const [done, setDone] = useState('');
  const [preparing, setPreparing] = useState(false);
  const review = (period: Period) => { setDone(''); setSelected(period); };
  // Falta el mes en curso: es lo primero. Si ya está, preparar otro queda detrás de un botón.
  const prepared = query.data?.billingPeriods.some((p) => `${p.year}-${String(p.month).padStart(2, '0')}` === today().slice(0, 7)) ?? false;
  const newPeriod = settings.data && query.data ? (
    <NewPeriod key={query.data.billingPeriods.length} dueDay={settings.data.dueDay} periods={query.data.billingPeriods} created={(period) => { setPreparing(false); query.reload(); review(period); }} />
  ) : <Notice>{settings.error}</Notice>;
  return (
    <>
      <PageHeader title="Cuotas" back={MORE} actions={prepared && <button type="button" className="secondary" onClick={() => { setDone(''); setPreparing(true); }}>Preparar otro mes</button>} />
      <Notice kind="ok">{done && <>{done} <Link to="/deudores">Ver deudores</Link></>}</Notice>
      {auto.data && <Automatic status={auto.data} />}
      {!prepared && newPeriod}
      <Loaded query={query}>
        {({ billingPeriods }) => billingPeriods.length === 0 ? <Empty title="Todavía no hay cuotas">Empezá por el mes que querés cobrar. Prepararlo no le cobra a nadie: antes de emitir ves a quiénes y cuánto.</Empty> : (
          <Table stack caption="Cuotas por mes" head={['Mes', 'Vence', { label: 'Cuotas', money: true }, { label: 'Emitido', money: true }, { label: 'Cobrado', money: true }, { label: 'Falta', money: true }, '']}>
            {billingPeriods.map((p) => (
              <Month key={p.id} period={p} missing={incomplete.data?.incomplete.find((i) => i.id === p.id)?.missingCount} review={() => review(p)} />
            ))}
          </Table>
        )}
      </Loaded>
      {preparing && newPeriod && <Dialog title="Preparar otro mes" onClose={() => setPreparing(false)}>{newPeriod}</Dialog>}
      {selected && (
        <Dialog title={`Emitir cuota de ${periodName(selected)}`} onClose={() => setSelected(null)}>
          <Issue period={selected} issued={(text) => { setDone(text); setSelected(null); query.reload(); incomplete.reload(); auto.reload(); }} />
        </Dialog>
      )}
    </>
  );
}

interface AutoStatus {
  enabled: boolean;
  started: boolean;
  nextDate: string | null;
  month: {
    year: number; month: number; issuedCount: number; lastAutomaticAt: string | null; pendingCount: number;
    lateDueDate: string | null; waitingForPrice: boolean;
  };
  blocked: { accountId: string; personName: string; reason: string }[];
}

/** Cuándo salen las próximas, qué salió este mes y a quién no se le pudo cobrar. */
function Automatic({ status: { enabled, started, nextDate, month, blocked } }: { status: AutoStatus }) {
  if (enabled && !started) {
    return (
      <section className="sheet" aria-labelledby="empezar">
        <h2 id="empezar">Empezar a cobrar</h2>
        <p>La primera vez preparás el mes, mirás a quiénes y cuánto, y confirmás. Desde ahí las cuotas salen solas cada mes. <Link to="/club/reglas">Cambiar el día</Link></p>
      </section>
    );
  }
  return (
    <section className="sheet" aria-label="Emisión automática">
      <p>{!enabled ? 'La emisión automática está apagada.' : month.pendingCount > 0 ? 'Las cuotas salen solas.' : <>Las cuotas salen solas. Las próximas, el <strong>{day(nextDate!)}</strong>.</>} <Link className="tap" to="/club/reglas">Cambiar<span className="sr"> las reglas de cobro</span></Link></p>
      {month.issuedCount > 0 && <p>{capital(periodName(month))}: {plural(month.issuedCount, 'cuota emitida', 'cuotas emitidas')}{month.lastAutomaticAt && `, las últimas solas el ${day(month.lastAutomaticAt.slice(0, 10))}`}.</p>}
      {month.pendingCount > 0 && <p>{plural(month.pendingCount, 'cuota sale', 'cuotas salen')} dentro de la próxima hora.</p>}
      {month.lateDueDate && <p>Como el vencimiento del mes ya pasó, {month.pendingCount > 0 ? 'vencen' : 'las que salieron después vencen'} el <strong>{day(month.lateDueDate)}</strong>.</p>}
      {month.waitingForPrice && <p>Solo falta cargar el precio: apenas esté, salen solas dentro de la hora.</p>}
      {blocked.length > 0 && (
        <details open={blocked.length <= 10}>
          <summary>No se le pudo cobrar a {plural(blocked.length, 'persona', 'personas')}</summary>
          <ul className="rows">{blocked.map((b, i) => <li key={`${b.accountId}-${i}`} className="line"><div><b>{b.personName}</b><small>{b.reason}</small></div></li>)}</ul>
        </details>
      )}
    </section>
  );
}

/** Un mes. `missing`: cuotas que faltan emitir en un mes ya emitido; sin definir, no falta ninguna. */
function Month({ period: p, missing, review }: { period: PeriodRow; missing?: number; review: () => void }) {
  const open = p.status === 'OPEN';
  return (
    <tr>
      <th scope="row" className="name">{capital(periodName(p))}{open && <> <span className="tag wait">Sin emitir</span></>}</th>
      <td className="off-phone">{day(p.dueDate)}</td>
      {open ? <><td className="num off-phone">–</td><td className="num off-phone">–</td><td className="num off-phone">–</td><td className="num off-phone">–</td></> : (
        <>
          <td className="num off-phone">{p.feeCount.toLocaleString('es-AR')}</td>
          <td className="num off-phone"><Money cents={p.issuedCents} /></td>
          <td className="num under full"><span className="unit">Cobrado </span><Money cents={p.collectedCents} /><span className="unit"> de {pesos(p.issuedCents)}</span></td>
          <td className="num main"><span className="unit">Falta </span><Money cents={p.outstandingCents} strong={p.outstandingCents > 0} /></td>
        </>
      )}
      <td className="act">
        {open && <button type="button" className="link" onClick={review}>Revisar y emitir<span className="sr"> {periodName(p)}</span></button>}
        {missing !== undefined && <button type="button" className="link" onClick={review}>{missing > 0 ? `Emitir ${missing === 1 ? 'la que falta' : `las ${missing.toLocaleString('es-AR')} que faltan`}` : 'Falta un precio'}<span className="sr"> de {periodName(p)}</span></button>}
      </td>
    </tr>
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
        const prorated = p.items.filter((i) => i.proration).length;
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
            {prorated > 0 && <p>{prorated === 1 ? 'Una cuota es más baja: el socio entró a mitad de mes y paga' : `${prorated.toLocaleString('es-AR')} cuotas son más bajas: esos socios entraron a mitad de mes y pagan`} solo los días que faltaban.</p>}
            {p.deferredCount > 0 && <p>{p.deferredCount === 1 ? 'Un alta de este mes no paga' : `${p.deferredCount.toLocaleString('es-AR')} altas de este mes no pagan`} ahora: {p.deferredCount === 1 ? 'empieza' : 'empiezan'} con la cuota del mes que viene.</p>}
            {(prorated > 0 || p.deferredCount > 0) && <p className="muted">Es lo que el club eligió en <Link to="/club/reglas">Reglas de cobro</Link>.</p>}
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
                      <div><b>{i.personName ?? i.accountName}</b><small>{i.concept}{i.discounts && i.discounts.length > 0 && `. ${i.discounts.map((d) => d.reason).join(', ')}`}{i.proration && `. El mes completo es ${pesos(i.proration.fullCents)}`}</small></div>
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
                  issued(`Se emitieron ${plural(result.createdCount, 'cuota', 'cuotas')} de ${periodName(period)}.${result.allocatedCount > 0 ? ` En ${result.allocatedCount} casos se usó lo que ya habían pagado por adelantado.` : ''}`);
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
      <form className="inline sheet" onSubmit={submit}>
        <Field label="Mes"><input type="month" required pattern="\d{4}-\d{2}" value={month} onChange={(e) => setMonth(e.target.value)} /></Field>
        <Field label="Vence"><input key={dueDate} name="dueDate" type="date" required defaultValue={dueDate} /></Field>
        <button disabled={busy}>{number ? `Preparar ${periodName({ year, month: number })}` : 'Preparar mes'}</button>
        <Notice>{error}</Notice>
      </form>
  );
}
