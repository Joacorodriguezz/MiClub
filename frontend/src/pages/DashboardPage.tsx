import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { useAccess } from '../features/permissions/AccessContext';
import { CheckIcon, ChevronIcon } from '../shared/components/icons';
import { PageHeader } from '../shared/components/layout';
import { Loaded, Loading, Money, Section, Stub } from '../shared/components/ui';
import type { Category, Dashboard, MercadoPago, Period, Transfer } from '../shared/types/api';
import { periodName, today } from '../shared/utils/format';

export function DashboardPage() {
  const { club } = useClub();
  const query = useClubQuery<Dashboard>('/dashboard');
  return (
    <>
      <PageHeader title="Inicio">
        <p>{query.data && !query.data.period ? `Faltan pocos pasos para que ${club.name} empiece a cobrar.` : 'Cómo viene la cobranza y qué hay para hacer.'}</p>
      </PageHeader>
      <Loaded query={query}>
        {(d) => d.period ? <><Collected period={d.period} dashboard={d} /><ToDo dashboard={d} /></> : <Setup hasAccounts={d.accountsCount > 0} />}
      </Loaded>
    </>
  );
}

function Collected({ period, dashboard: d }: { period: NonNullable<Dashboard['period']>; dashboard: Dashboard }) {
  const rate = period.billedCents > 0 ? Math.round((period.collectedCents / period.billedCents) * 100) : 0;
  const missing = period.billedCents - period.collectedCents;
  return (
    <>
      <section className="ticket home-ticket" aria-labelledby="cobrado">
        <Stub year={period.year} month={period.month} tone="solid" />
        <div className="ticket-body">
          <h2 id="cobrado">Cobrado de la cuota de {periodName(period)}</h2>
          <p><Money cents={period.collectedCents} big /></p>
          <progress max={100} value={rate} aria-label="Cobrado de la cuota" />
          <div className="spread">
            <span><strong>{rate} %</strong> de <Money cents={period.billedCents} /> emitidos</span>
            {missing > 0 && <span>Faltan <Money cents={missing} strong /></span>}
          </div>
        </div>
      </section>
      <dl className="figures sheet">
        <div><dt>Deuda vencida total</dt><dd><Money cents={d.overdueCents} /></dd></div>
        <div><dt>Recibido este mes</dt><dd><Money cents={d.receivedThisMonthCents} /></dd></div>
        <div><dt>Socios activos</dt><dd>{d.activePeople}</dd></div>
      </dl>
    </>
  );
}

function useSetupData() {
  return {
    categories: useClubQuery<{ categories: Category[] }>('/categories').data?.categories,
    periods: useClubQuery<{ billingPeriods: Period[] }>('/billing-periods').data?.billingPeriods,
    mercadoPago: useClubQuery<MercadoPago>('/mercado-pago').data,
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Pendientes concretos, armados con lo que ya informa la API. */
function ToDo({ dashboard: d }: { dashboard: Dashboard }) {
  const { categories, periods, mercadoPago } = useSetupData();
  const { can, role } = useAccess();
  // Cada pendiente se muestra solo a quien puede hacerlo: nada que termine en «No tenés acceso».
  const transfers = useClubQuery<{ transfers: Transfer[] }>(can('transfers.reconcile') ? '/transfers' : null).data?.transfers;
  const [year, month] = today().split('-').map(Number) as [number, number];
  const unpriced = categories?.filter((c) => c.peopleCount > 0 && c.currentPriceCents === null) ?? [];
  const pendingIssue = periods && !periods.some((p) => p.year === year && p.month === month && p.status !== 'OPEN');
  const tasks: { to: string; mark: ReactNode; bad?: boolean; title: string; detail: string }[] = [];
  if (unpriced.length > 0 && can('pricing.manage')) {
    tasks.push({ to: '/categorias', mark: unpriced.length, title: `Falta el precio de ${unpriced.map((c) => c.name).join(', ')}`, detail: 'Sin precio no se puede emitir la cuota.' });
  }
  if (pendingIssue && can('billing.issue')) tasks.push({ to: '/cuotas', mark: '1', title: `Emitir la cuota de ${periodName({ year, month })}`, detail: 'Todavía no se generó. Antes de emitir vas a ver el total.' });
  if (transfers && transfers.length > 0) {
    tasks.push({ to: '/transferencias', mark: transfers.length, title: plural(transfers.length, 'transferencia por identificar', 'transferencias por identificar'), detail: 'Confirmá de quién es cada una para que baje la deuda.' });
  }
  if (d.accountsInArrears > 0 && can('debtors.notify')) {
    tasks.push({ to: '/cobranza', mark: d.accountsInArrears, bad: true, title: plural(d.accountsInArrears, 'cuenta en mora', 'cuentas en mora'), detail: 'Mandales un recordatorio por WhatsApp.' });
  }
  if (role === 'OWNER' && mercadoPago?.available && mercadoPago.status !== 'CONNECTED') {
    tasks.push({ to: '/club', mark: '!', title: 'Conectar Mercado Pago', detail: 'Hasta entonces los socios no pueden pagar por link.' });
  }
  return (
    <Section title="Para hacer">
      {!categories || !periods ? <Loading /> : (
        <ul className="rows">
          {tasks.map((t) => (
            <li key={t.title}>
              <Link className="task" to={t.to}>
                <span className={t.bad ? 'badge bad' : 'badge'} aria-hidden="true">{t.mark}</span>
                <span><strong>{t.title}</strong><small>{t.detail}</small></span>
                <ChevronIcon />
              </Link>
            </li>
          ))}
          {tasks.length === 0 && <li className="row"><span className="badge ok"><CheckIcon /></span><span><strong>No hay nada pendiente</strong><small>La cuota del mes está emitida y nadie debe cuotas vencidas.</small></span></li>}
        </ul>
      )}
    </Section>
  );
}

/** Club recién creado: qué hacer primero. Marca lo hecho y destaca solo el paso que sigue. */
function Setup({ hasAccounts }: { hasAccounts: boolean }) {
  const { categories, periods, mercadoPago } = useSetupData();
  if (!categories || !periods) return <Loading />;
  const priced = categories.length > 0 && categories.every((c) => c.currentPriceCents !== null);
  const steps = [
    { title: 'Cargá el padrón', detail: 'Subí la planilla que ya usan, sin acomodarla.', to: '/importar', action: 'Importar planilla', done: hasAccounts },
    { title: 'Poné los precios', detail: 'Cuánto paga por mes cada categoría de socio.', to: '/categorias', action: 'Cargar precios', done: priced },
    ...(mercadoPago?.available ? [{ title: 'Conectá Mercado Pago', detail: 'Para cobrar por link. La plata va directo a la cuenta del club.', to: '/club', action: 'Ir a conectar', done: mercadoPago.status === 'CONNECTED' }] : []),
    { title: 'Emití la primera cuota', detail: 'Vas a ver a quiénes y por cuánto antes de confirmar.', to: '/cuotas', action: 'Emitir cuota', done: false },
  ];
  const next = steps.findIndex((s) => !s.done);
  return (
    <>
      <ol className="setup">
        {steps.map((s, i) => (
          <li key={s.title} className={s.done ? 'done' : i === next ? 'next' : undefined} aria-current={i === next ? 'step' : undefined}>
            <span className="badge">{s.done ? <CheckIcon /> : i + 1}</span>
            <div><h2>{s.title}{s.done && <span className="sr"> (hecho)</span>}</h2><p>{s.detail}</p></div>
            {!s.done && <Link className={i === next ? 'button' : 'button secondary'} to={s.to}>{s.action}</Link>}
          </li>
        ))}
      </ol>
      {!hasAccounts && <p className="muted">¿Son pocos socios? También podés <Link to="/categorias">crear las categorías</Link> y después <Link to="/cuentas">cargarlos a mano</Link>.</p>}
    </>
  );
}
