import { Fragment, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { debtorLabel } from '../features/debtors/debtors';
import { NONE } from '../features/sports/sportFilter';
import { Needs, useAccess } from '../features/permissions/AccessContext';
import { connectionNotice } from '../features/payments/openCheckouts';
import { ChevronIcon } from '../shared/components/icons';
import { useTitle } from '../shared/components/layout';
import { Loaded, Loading, Money, Section } from '../shared/components/ui';
import type { Category, ClubHome, Dashboard, DebtorPage, DisciplinesSummary, CollectionMethod, DniConflicts, MissingDni, PaymentReviews, Period } from '../shared/types/api';
import { capital, monthName, periodName, pesos, shortMonth } from '../shared/utils/format';

const longDate = (iso: string) => capital(new Intl.DateTimeFormat('es-AR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(iso)));

export function HomePage() {
  const { can } = useAccess();
  // Sin permiso para ver la plata, cada persona arranca en lo que sí puede usar.
  return <Needs permission="finance.view" fallback={<Navigate to={can('members.view') ? '/socios' : can('squad.view') ? '/planteles' : '/club'} replace />}><Home /></Needs>;
}

function Home() {
  useTitle('Inicio');
  const query = useClubQuery<ClubHome>('/home');
  const home = query.data;
  // Sin nada emitido puede ser un club recién creado: recién ahí hace falta saberlo.
  const quiet = home !== null && home.progress.chargedCents === 0 && home.progress.previousChargedCents === 0;
  const dashboard = useClubQuery<Dashboard>(quiet ? '/dashboard' : null);
  return (
    <div className="page home">
      <Loaded query={query}>
        {(h) => quiet && !dashboard.data ? <Loaded query={dashboard}>{() => null}</Loaded>
          : quiet && !dashboard.data!.period ? <Setup hasAccounts={dashboard.data!.accountsCount > 0} />
          : <Overview home={h} />}
      </Loaded>
    </div>
  );
}

function useSetupData() {
  const { role } = useAccess();
  const methods = useClubQuery<{ methods: CollectionMethod[] }>(role === 'OWNER' ? '/payment-methods' : null).data?.methods;
  return {
    categories: useClubQuery<{ categories: Category[] }>('/categories').data?.categories,
    periods: useClubQuery<{ billingPeriods: Period[] }>('/billing-periods').data?.billingPeriods,
    /** Solo para el dueño, que es quien conecta. Null: este ambiente no ofrece ninguno. */
    online: methods?.length ? methods.some((m) => m.ready) : null,
    lost: methods?.some((m) => m.reconnectRequired) ?? false,
    notices: methods?.map(connectionNotice).filter((text) => text !== null) ?? [],
  };
}

interface Task { to: string; count: number | null; text: string; cents?: number }

function useTasks({ tasks: t, month }: ClubHome): Task[] {
  const { can } = useAccess();
  const { categories, periods, online, lost, notices } = useSetupData();
  const review = useClubQuery<PaymentReviews>('/payments/review');
  const reviews = review.data;
  const noDni = useClubQuery<MissingDni>(can('members.view') ? '/people/missing-dni' : null);
  const sameDni = useClubQuery<DniConflicts>(can('members.view') ? '/people/dni-conflicts' : null);
  const missing = noDni.data?.total ?? 0;
  const repeated = sameDni.data?.total ?? 0;
  // Una consulta que falla no es un cero.
  const failed = (q: { data: unknown; error: string }) => q.data === null && q.error !== '';
  const toReview = reviews ? reviews.excess.length + reviews.advances.length : 0;
  const unpriced = categories?.filter((c) => c.peopleCount > 0 && c.currentPriceCents === null).length ?? 0;
  const one = (n: number, single: string, many: string) => ({ count: n, text: n === 1 ? single : many });
  const list: (Task | false | undefined)[] = [
    ...notices.map((text) => ({ to: '/club/cobro', count: null, text })),
    can('pricing.manage') && unpriced > 0 && { to: '/categorias', ...one(unpriced, 'tipo de socio sin precio', 'tipos de socio sin precio') },
    can('billing.issue') && periods && !periods.some((p) => p.year === month.year && p.month === month.month && p.status !== 'OPEN')
      && { to: '/cuotas', count: 1, text: `mes sin emitir: ${periodName(month)}` },
    can('transfers.reconcile') && t.unidentifiedTransfers.count > 0
      && { to: '/transferencias', ...one(t.unidentifiedTransfers.count, 'transferencia sin identificar', 'transferencias sin identificar'), cents: t.unidentifiedTransfers.totalCents },
    failed(review) && { to: '/pagos/revisar', count: null, text: 'Pagos para revisar: no se pudo calcular' },
    toReview > 0 && { to: '/pagos/revisar', ...one(toReview, 'pago para revisar', 'pagos para revisar') },
    t.lateFeesToReview === null && { to: '/recargos', count: null, text: 'Recargos por mora para revisar: no se pudo calcular' },
    t.lateFeesToReview !== null && t.lateFeesToReview > 0 && { to: '/recargos', ...one(t.lateFeesToReview, 'recargo por mora para revisar', 'recargos por mora para revisar') },
    t.overduePromises > 0 && { to: '/deudores?aviso=promesa', ...one(t.overduePromises, 'promesa de pago vencida', 'promesas de pago vencidas') },
    can('debtors.notify') && t.unnoticedPeople > 0 && { to: '/deudores?aviso=sin', ...one(t.unnoticedPeople, 'socio debe y nadie le avisó', 'socios deben y nadie les avisó') },
    t.noPhonePeople > 0 && { to: '/deudores?aviso=sintel', ...one(t.noPhonePeople, 'socio debe y no tiene teléfono', 'socios deben y no tienen teléfono') },
    failed(sameDni) && { to: '/socios/dni', count: null, text: 'DNI repetidos: no se pudo calcular' },
    failed(noDni) && { to: '/socios/dni', count: null, text: 'Socios sin DNI: no se pudo calcular' },
    repeated > 0 && { to: '/socios/dni', ...one(repeated, 'DNI repetido en más de un socio', 'DNI repetidos en más de un socio') },
    missing > 0 && { to: '/socios/dni', ...one(missing, 'socio sin DNI', 'socios sin DNI') },
    online === false && !lost && { to: '/club/cobro', count: 1, text: 'medio de cobro sin conectar: los socios no pueden pagar desde la app' },
  ];
  return list.filter((x): x is Task => Boolean(x));
}

function Overview({ home: h }: { home: ClubHome }) {
  const tasks = useTasks(h);
  const { percent } = h.progress;
  const month = monthName(h.month.month);
  // Dos preguntas distintas: cómo viene la cuota de este mes, y cuánta plata entró en el mes, sea de la cuota que sea.
  const { otherMissingThisMonthCents: others, lateFeesMissingThisMonthCents: late } = h.collection;
  const kpis: [string, number, ...(string | false)[]][] = [
    [`Cuota de ${month} cobrada`, h.collection.collectedCents, percent === null ? 'Todavía no se emitió' : `${percent} % de lo emitido`],
    [`Falta cobrar de ${month}`, h.collection.missingThisMonthCents, late > 0 && `Aparte, ${pesos(late)} de recargos`, others > 0 && `Aparte, ${pesos(others)} de otros cargos`],
    ['Deuda anterior', h.collection.missingPreviousMonthsCents, 'De meses ya pasados'],
    [`Plata que entró en ${month}`, h.collection.receivedThisMonthCents, 'De cualquier mes'],
  ];
  return (
    <>
      <header><h1>{capital(periodName(h.month))}</h1><p className="muted">{longDate(h.today)}</p></header>
      <dl className="kpi">{kpis.map(([name, cents, ...notes]) => <div key={name}><dt>{name}</dt><dd><Money cents={cents} />{notes.map((note) => note && <small key={note}>{note}</small>)}</dd></div>)}</dl>
      <Section title="Pendientes">
        {tasks.length === 0 ? <p>No queda nada pendiente.</p> : (
          <ul className="pending">
            {tasks.map((t) => <li key={t.text}><Link to={t.to}>{t.count === null ? <b aria-hidden="true">!</b> : <b>{t.count.toLocaleString('es-AR')}</b>}<span>{t.text}</span>{t.cents !== undefined && <span>{pesos(t.cents)}</span>}</Link></li>)}
          </ul>
        )}
      </Section>
      <Owing people={h.tasks.debtorPeople} />
      <Disciplines home={h} />
    </>
  );
}

const categoryLink = (disciplineId: string, leagueId: string, category: string | null) =>
  `/deudores?${new URLSearchParams({ disciplina: disciplineId, liga: leagueId, categoria: category ?? NONE })}`;

/** Quiénes deben más: primero más meses, después más plata. Con lo que hacen en el club. Cada renglón abre la ficha. */
function Owing({ people }: { people: number }) {
  const query = useClubQuery<DebtorPage>(people > 0 ? '/debtors/families?limit=5' : null);
  if (people === 0) return null;
  return (
    <Section title="Quiénes deben más" actions={<Link className="tap" to="/deudores">{people === 1 ? 'Ver en Deudores' : `Ver los ${people.toLocaleString('es-AR')} que deben`}</Link>}>
      <Loaded query={query}>
        {({ families }) => (
          <div className="table fit">
            <table className="stack" aria-label="Quiénes deben más">
              <thead><tr><th scope="col">Socio</th><th scope="col">Disciplina y categoría</th><th scope="col" className="num">Meses que debe</th><th scope="col" className="num">Deuda vencida</th></tr></thead>
              <tbody>
                {families.map((f) => {
                  const { name, names, sports } = debtorLabel(f);
                  return (
                    <tr key={f.accountId} className="row-link">
                      <th scope="row" className="name"><Link className="open" to={`/deudores/${f.accountId}`}>{name}</Link>{names && <small>{names}</small>}</th>
                      <td className="under">{sports}</td>
                      <td className="num side">{f.monthsOwed > 0 ? f.monthsOwed : '–'}{f.monthsOwed > 0 && <span className="unit"> {f.monthsOwed === 1 ? 'mes' : 'meses'}</span>}</td>
                      <td className="num main"><Money cents={f.overdueCents} strong /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Loaded>
    </Section>
  );
}

function Disciplines({ home: h }: { home: ClubHome }) {
  const [open, setOpen] = useState<string | null>(null);
  const summary = useClubQuery<DisciplinesSummary>('/disciplines-summary');
  // Lo que no es de ninguna disciplina va en la misma tabla: así suma toda la deuda vencida.
  const rows = [
    ...h.disciplines.map((d) => ({ id: d.disciplineId, name: d.name, percent: d.monthPercent, debtors: d.debtorPeople.toLocaleString('es-AR'), cents: d.overdueCents })),
    { id: null, name: 'Cuota social', percent: h.socialFee.monthPercent, debtors: h.socialFee.debtors.toLocaleString('es-AR'), cents: h.socialFee.overdueCents },
    { id: null, name: 'Cargos a la cuenta', percent: h.accountCharges.monthPercent, debtors: h.accountCharges.debtors.toLocaleString('es-AR'), cents: h.accountCharges.overdueCents },
  ].filter((r) => r.id !== null || r.cents > 0 || r.percent !== null).sort((a, b) => b.cents - a.cents);
  if (rows.length === 0) return null;
  const outlier = (leagueId: string, category: string | null) => h.outliers.find((o) => o.leagueId === leagueId && o.category === category);
  return (
    <Section title="Por disciplina">
      <div className="table fit">
        <table className="stack" aria-label="Por disciplina">
          <thead><tr><th scope="col">Disciplina</th><th scope="col" className="num">Cobrado en {shortMonth(h.month.month)}.</th><th scope="col" className="num">Socios que deben</th><th scope="col" className="num">Deuda vencida</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <Fragment key={r.name}>
                <tr className={r.id ? 'row-link' : undefined}>
                  <th scope="row" className={r.id ? 'name' : 'name no-detail'}>{r.id ? <button type="button" className="expand" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}><ChevronIcon size={16} />{r.name}</button> : r.name}</th>
                  <td className="num under">{r.percent === null ? <span className="muted">Sin cuota este mes</span> : <>{r.percent} %<span className="unit"> cobrado en {shortMonth(h.month.month)}.</span></>}</td>
                  <td className="num side">{r.debtors}<span className="unit"> {r.debtors === '1' ? 'debe' : 'deben'}</span></td>
                  <td className="num main"><Money cents={r.cents} strong /></td>
                </tr>
                {r.id !== null && open === r.id && (summary.data ? summary.data.categories.filter((c) => c.disciplineId === r.id && c.enrolled > 0).sort((a, b) => b.debtors / b.enrolled - a.debtors / a.enrolled).map((c) => {
                  const high = outlier(c.leagueId, c.category);
                  return (
                    <tr key={`${c.leagueId}${c.category}`} className="detail row-link">
                      <th scope="row" colSpan={2} className="name">
                        <Link className="open" to={categoryLink(c.disciplineId, c.leagueId, c.category)}>{c.category ?? 'Sin categoría'}</Link>
                        <small>{c.leagueName}{high && `. Debe más que el resto: ${Math.round(high.overdueRatioBp / 100)} % de lo vencido, contra ${Math.round(high.clubRatioBp / 100)} % en el club`}</small>
                      </th>
                      <td className="num side">{`${c.debtors}\u00a0de\u00a0${c.enrolled}`}<span className="unit"> {c.enrolled === 1 ? 'debe' : 'deben'}</span></td>
                      <td className="num main"><Money cents={c.overdueCents} /></td>
                    </tr>
                  );
                }) : <tr className="detail"><td colSpan={4} className="full">{summary.error || 'Cargando…'}</td></tr>)}
              </Fragment>
            ))}
          </tbody>
          <tfoot><tr><th scope="row" colSpan={3} className="name no-detail">Total<span className="unit"> de deuda vencida</span></th><td className="num main"><Money cents={rows.reduce((sum, r) => sum + r.cents, 0)} /></td></tr></tfoot>
        </table>
      </div>
    </Section>
  );
}

/** Club recién creado: qué hacer primero. Marca lo hecho y destaca solo el paso que sigue. */
function Setup({ hasAccounts }: { hasAccounts: boolean }) {
  const { club } = useClub();
  const { can } = useAccess();
  const { categories, periods, online } = useSetupData();
  if (!categories || !periods) return <Loading />;
  const priced = categories.length > 0 && categories.every((c) => c.currentPriceCents !== null);
  const steps = [
    can('members.edit') && { title: 'Cargá el padrón', detail: 'Subí la planilla que ya usan, sin acomodarla.', to: '/importar', action: 'Importar planilla', done: hasAccounts },
    can('pricing.manage') && { title: 'Poné los precios', detail: 'Cuánto paga por mes cada tipo de socio.', to: '/categorias', action: 'Cargar precios', done: priced },
    online !== null && { title: 'Conectá un medio de cobro', detail: 'Para cobrar desde el celular. La plata va directo a la cuenta del club.', to: '/club/cobro', action: 'Ir a conectar', done: online },
    can('billing.issue') && { title: 'Emití la primera cuota', detail: 'Vas a ver a quiénes y por cuánto antes de confirmar.', to: '/cuotas', action: 'Emitir cuota', done: false },
  ].filter((s) => s !== false && s !== undefined);
  const next = steps.findIndex((s) => !s.done);
  return (
    <>
      <header><h1>Primeros pasos</h1><p className="muted">Lo que falta para que {club.name} empiece a cobrar.</p></header>
      <ol className="setup">
        {steps.map((s, i) => (
          <li key={s.title} aria-current={i === next ? 'step' : undefined}>
            <div><h2>{s.title}</h2><p>{s.detail}</p></div>
            {s.done ? <span>Hecho</span> : <Link className={i === next ? 'button' : 'button secondary'} to={s.to}>{s.action}</Link>}
          </li>
        ))}
      </ol>
      {!hasAccounts && can('members.edit') && <p>¿Son pocos socios? También podés <Link to="/categorias">crear los tipos de socio</Link> y después <Link to="/socios">cargarlos a mano</Link>.</p>}
    </>
  );
}
