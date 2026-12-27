import type { ReactNode } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { Tenths } from '../features/libreta/LibretaView';
import { Needs, useAccess } from '../features/permissions/AccessContext';
import { SignOut } from '../features/auth/SignOut';
import { ClubSwitch } from '../layouts/OrganizationLayout/OrganizationLayout';
import { AlertIcon, CheckIcon, ChevronIcon } from '../shared/components/icons';
import { useTitle } from '../shared/components/layout';
import { Loaded, Loading, Money } from '../shared/components/ui';
import type { Category, ClubHome, Dashboard, DisciplinesSummary, MercadoPago, Period } from '../shared/types/api';
import { capital, monthName, periodName, plural } from '../shared/utils/format';

const longDate = (iso: string) => capital(new Intl.DateTimeFormat('es-AR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(iso)));

export function HomePage() {
  const { can } = useAccess();
  // Sin permiso para ver la plata, cada persona arranca en lo que sí puede usar.
  return <Needs permission="finance.view" fallback={<Navigate to={can('members.view') ? '/cuentas' : '/club'} replace />}><Home /></Needs>;
}

function Home() {
  useTitle('Inicio');
  const query = useClubQuery<ClubHome>('/home');
  const home = query.data;
  // Sin nada emitido puede ser un club recién creado: recién ahí hace falta saberlo.
  const quiet = home !== null && home.progress.chargedCents === 0 && home.progress.previousChargedCents === 0;
  const dashboard = useClubQuery<Dashboard>(quiet ? '/dashboard' : null);
  return (
    <div className="home">
      <Loaded query={query}>
        {(h) => quiet && !dashboard.data ? <Loaded query={dashboard}>{() => null}</Loaded>
          : quiet && !dashboard.data!.period ? <Setup hasAccounts={dashboard.data!.accountsCount > 0} />
          : <Overview home={h} />}
      </Loaded>
    </div>
  );
}

function useSetupData() {
  return {
    categories: useClubQuery<{ categories: Category[] }>('/categories').data?.categories,
    periods: useClubQuery<{ billingPeriods: Period[] }>('/billing-periods').data?.billingPeriods,
    mercadoPago: useClubQuery<MercadoPago>('/mercado-pago').data,
  };
}

interface Task { to: string; mark: ReactNode; title: string; detail: string }

function useTasks({ tasks: t, month }: ClubHome): Task[] {
  const { can, role } = useAccess();
  const { categories, periods, mercadoPago } = useSetupData();
  const unpriced = categories?.filter((c) => c.peopleCount > 0 && c.currentPriceCents === null) ?? [];
  const list: (Task | false | undefined)[] = [
    can('pricing.manage') && unpriced.length > 0 && { to: '/categorias', mark: <AlertIcon size={34} />, title: `Falta el precio de ${unpriced.map((c) => c.name).join(', ')}`, detail: 'Sin precio no se puede emitir la cuota' },
    can('billing.issue') && periods && !periods.some((p) => p.year === month.year && p.month === month.month && p.status !== 'OPEN')
      && { to: '/cuotas', mark: <AlertIcon size={34} />, title: `Emitir la cuota de ${periodName(month)}`, detail: 'Antes de confirmar vas a ver el total' },
    can('transfers.reconcile') && t.unidentifiedTransfers.count > 0
      && { to: '/transferencias', mark: t.unidentifiedTransfers.count, title: t.unidentifiedTransfers.count === 1 ? 'transferencia sin nombre' : 'transferencias sin nombre', detail: 'Falta decir de quién son' },
    t.overduePromises > 0 && { to: '/deudores?aviso=promesa', mark: t.overduePromises, title: t.overduePromises === 1 ? 'familia prometió y no pagó' : 'familias prometieron y no pagaron', detail: 'La fecha ya pasó' },
    can('debtors.notify') && t.unnoticedFamilies > 0
      && { to: '/deudores?aviso=sin', mark: t.unnoticedFamilies, title: t.unnoticedFamilies === 1 ? 'familia debe y nadie le avisó' : 'familias deben y nadie les avisó', detail: 'Se les puede escribir ahora' },
    t.noPhoneFamilies > 0 && { to: '/deudores?aviso=sintel', mark: t.noPhoneFamilies, title: t.noPhoneFamilies === 1 ? 'familia debe y no tiene teléfono' : 'familias deben y no tienen teléfono', detail: 'Pedilo cuando pasen por el club' },
    role === 'OWNER' && mercadoPago?.available && mercadoPago.status !== 'CONNECTED'
      && { to: '/club/configuracion', mark: <AlertIcon size={34} />, title: 'Conectar Mercado Pago', detail: 'Hasta entonces los socios no pueden pagar desde el celular' },
  ];
  return list.filter((x): x is Task => Boolean(x));
}

function Overview({ home: h }: { home: ClubHome }) {
  const tasks = useTasks(h);
  const month = monthName(h.month.month);
  const { percent, previousPercent } = h.progress;
  const previous = monthName(h.month.month === 1 ? 12 : h.month.month - 1);
  return (
    <>
      <header className="band">
        <ClubSwitch />
        <h1>Para hacer hoy<small>{longDate(h.today)}</small></h1>
        <ul className="tasks">
          {tasks.map((t) => (
            <li key={t.title}><Link to={t.to}><b className="num">{typeof t.mark === 'number' ? t.mark.toLocaleString('es-AR') : t.mark}</b><span>{t.title}<small>{t.detail}</small></span><ChevronIcon /></Link></li>
          ))}
          {tasks.length === 0 && <li className="row"><CheckIcon size={34} /><span>No queda nada pendiente.</span></li>}
        </ul>
      </header>
      <div className="home-body">
        <section aria-labelledby="mes">
          {percent === null ? <h2 id="mes">Todavía no hay cuotas de {month}</h2> : (
            <>
              <h2 id="mes">{capital(month)} va por el {percent} %</h2>
              <Tenths percent={percent} size="big" />
              {previousPercent !== null && <p>{percent === previousPercent ? `Igual que ${previous} a esta altura.` : `A esta altura de ${previous} iba por el ${previousPercent} %.`}</p>}
            </>
          )}
          <dl className="totals">
            <div><dt>Cobrado de {month}</dt><dd><Money cents={h.collection.collectedCents} /></dd></div>
            <div><dt>Falta de {month}</dt><dd><Money cents={h.collection.missingThisMonthCents} /></dd></div>
            <div><dt>Falta de meses anteriores</dt><dd><Money cents={h.collection.missingPreviousMonthsCents} /></dd></div>
          </dl>
        </section>
        {h.disciplines.length > 0 && <Disciplines home={h} />}
        {h.outliers.length > 0 && (
          <section className="watch" aria-labelledby="mirar">
            <h2 id="mirar">Categorías para mirar</h2>
            <p>Deben bastante más que el resto del club.</p>
            <ul>
              {h.outliers.slice(0, 3).map((o) => (
                <li key={`${o.leagueId}${o.category}`}>
                  <Link to={categoryLink(o.disciplineId, o.leagueId, o.category)}>
                    <b>{o.disciplineName} {o.category}</b>
                    <span className="num">Falta cobrar el {Math.round(o.overdueRatioBp / 100)} % de lo vencido. En el club, el {Math.round(o.clubRatioBp / 100)} %</span>
                    <ChevronIcon />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </>
  );
}

const categoryLink = (disciplineId: string, leagueId: string, category: string | null) =>
  `/deudores?${new URLSearchParams({ disciplina: disciplineId, categoria: category === null ? 'sin' : `${leagueId}|${category}` })}`;

/** Un renglón de «Por disciplina»: cómo viene el mes y cuánto quedó vencido. */
function FeeRow({ name, percent, month, debtors, overdueCents, unit }: { name: string; percent: number | null; month: string; debtors: number; overdueCents: number; unit: [string, string] }) {
  // Sin cuota este mes, lo que se debe es de antes: si no se aclara, parece un error.
  const before = percent === null ? ', de meses anteriores' : '';
  return (
    <>
      <b>{name}</b>
      <span className="num">{percent !== null && `${percent} %`}</span>
      {percent === null ? <span>Sin cuota en {month}</span> : <Tenths percent={percent} />}
      <span className="num">{debtors === 0 ? 'nadie debe' : `${debtors === 1 ? 'debe' : 'deben'} ${plural(debtors, ...unit)}${before}`}</span>
      <span className="num">{overdueCents > 0 && <Money cents={overdueCents} />}</span>
    </>
  );
}

function Disciplines({ home: h }: { home: ClubHome }) {
  const summary = useClubQuery<DisciplinesSummary>('/disciplines-summary');
  const month = monthName(h.month.month);
  const list = [...h.disciplines].sort((a, b) => (a.monthPercent ?? 101) - (b.monthPercent ?? 101) || b.overdueCents - a.overdueCents);
  // Lo que no es de ninguna disciplina va aparte: así la lista suma toda la deuda vencida.
  const others = [
    { name: 'Cuota social', fees: h.socialFee, unit: ['socio', 'socios'] as [string, string] },
    { name: 'Cargos a la familia entera', fees: h.accountCharges, unit: ['familia', 'familias'] as [string, string] },
  ].filter((o) => o.fees.overdueCents > 0 || o.fees.monthPercent !== null);
  const total = [...list, ...others.map((o) => o.fees)].reduce((sum, r) => sum + r.overdueCents, 0);
  return (
    <section className="by-discipline" aria-labelledby="disciplinas">
      <h2 id="disciplinas">Por disciplina</h2>
      <p>Cuánto se cobró de {month} y cuánto hay vencido. Tocá una disciplina para ver sus categorías.</p>
      {list.map((d) => (
        <details key={d.disciplineId}>
          <summary className="fee-row">
            <FeeRow name={d.name} percent={d.monthPercent} month={month} debtors={d.debtorPeople} overdueCents={d.overdueCents} unit={['socio', 'socios']} />
            <ChevronIcon size={20} />
          </summary>
          <Loaded query={summary}>
            {({ categories }) => (
              <ul className="categories">
                {categories.filter((c) => c.disciplineId === d.disciplineId && c.enrolled > 0).sort((a, b) => b.debtors / b.enrolled - a.debtors / a.enrolled).map((c) => (
                  <li key={`${c.leagueId}${c.category}`}>
                    <Link to={categoryLink(c.disciplineId, c.leagueId, c.category)}>
                      <span>{c.category ?? 'Sin categoría'}<small>{c.leagueName}</small></span>
                      <Tenths percent={100 - (100 * c.debtors) / c.enrolled} size="mini" />
                      <span className="num">{c.debtors > 0 ? `deben ${c.debtors} de ${c.enrolled}` : 'al día'}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Loaded>
          {d.debtorPeople > 0 && <Link className="button secondary" to={`/deudores?disciplina=${d.disciplineId}`}>Ver los deudores de {d.name}</Link>}
        </details>
      ))}
      {others.map((o) => <div key={o.name} className="fee-row"><FeeRow name={o.name} percent={o.fees.monthPercent} month={month} debtors={o.fees.debtors} overdueCents={o.fees.overdueCents} unit={o.unit} /></div>)}
      <p className="fee-total"><b>Vencido en total</b><Money cents={total} strong /></p>
    </section>
  );
}

/** Club recién creado: qué hacer primero. Marca lo hecho y destaca solo el paso que sigue. */
function Setup({ hasAccounts }: { hasAccounts: boolean }) {
  const { club } = useClub();
  const { can, role } = useAccess();
  const { categories, periods, mercadoPago } = useSetupData();
  if (!categories || !periods) return <Loading />;
  const priced = categories.length > 0 && categories.every((c) => c.currentPriceCents !== null);
  const steps = [
    can('members.edit') && { title: 'Cargá el padrón', detail: 'Subí la planilla que ya usan, sin acomodarla.', to: '/importar', action: 'Importar planilla', done: hasAccounts },
    can('pricing.manage') && { title: 'Poné los precios', detail: 'Cuánto paga por mes cada tipo de socio.', to: '/categorias', action: 'Cargar precios', done: priced },
    role === 'OWNER' && mercadoPago?.available && { title: 'Conectá Mercado Pago', detail: 'Para cobrar desde el celular. La plata va directo a la cuenta del club.', to: '/club/configuracion', action: 'Ir a conectar', done: mercadoPago.status === 'CONNECTED' },
    can('billing.issue') && { title: 'Emití la primera cuota', detail: 'Vas a ver a quiénes y por cuánto antes de confirmar.', to: '/cuotas', action: 'Emitir cuota', done: false },
  ].filter((s) => s !== false && s !== undefined);
  const next = steps.findIndex((s) => !s.done);
  return (
    <>
      <header className="band"><ClubSwitch /><h1>Primeros pasos<small>Lo que falta para que {club.name} empiece a cobrar.</small></h1></header>
      <div className="page">
        <ol className="setup">
          {steps.map((s, i) => (
            <li key={s.title} aria-current={i === next ? 'step' : undefined}>
              {s.done ? <span className="stamp"><CheckIcon /></span> : <span className="step num">{i + 1}</span>}
              <div><h2>{s.title}{s.done && <span className="sr"> (hecho)</span>}</h2><p>{s.detail}</p></div>
              {!s.done && <Link className={i === next ? 'button' : 'button secondary'} to={s.to}>{s.action}</Link>}
            </li>
          ))}
        </ol>
        {!hasAccounts && can('members.edit') && <p>¿Son pocos socios? También podés <Link to="/categorias">crear los tipos de socio</Link> y después <Link to="/cuentas">cargarlos a mano</Link>.</p>}
        <div className="row"><SignOut /></div>
      </div>
    </>
  );
}
