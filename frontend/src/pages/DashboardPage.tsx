import { Link } from 'react-router-dom';
import { useClubQuery } from '../features/auth/AuthContext';
import { Loaded, Money } from '../shared/components/ui';
import type { Dashboard } from '../shared/types/api';
import { periodName } from '../shared/utils/format';

export function DashboardPage() {
  const query = useClubQuery<Dashboard>('/dashboard');
  return (
    <>
      <h1>Panel</h1>
      <Loaded query={query}>
        {(d) => {
          if (d.accountsCount === 0) return <FirstSteps />;
          const rate = d.period && d.period.billedCents > 0 ? Math.round((d.period.collectedCents / d.period.billedCents) * 100) : 0;
          return (
            <>
              <section className="card lead-stat">
                {d.period ? (
                  <>
                    <h2>Cuota de {periodName(d.period)}</h2>
                    <p><Money cents={d.period.collectedCents} strong /> cobrados de <Money cents={d.period.billedCents} /></p>
                    <progress max={100} value={rate} aria-label="Cobrado de la cuota" />
                    <p className="muted">{rate} % de lo emitido</p>
                  </>
                ) : (
                  <><h2>Todavía no emitiste ninguna cuota</h2><p><Link to="/cuotas">Emitir el primer período</Link></p></>
                )}
              </section>
              <dl className="stats">
                <div><dt>Deuda vencida</dt><dd><Money cents={d.overdueCents} /></dd><Link to="/cobranza">{d.accountsInArrears} cuentas en mora</Link></div>
                <div><dt>Recibido este mes</dt><dd><Money cents={d.receivedThisMonthCents} /></dd><span className="muted">por todos los medios</span></div>
                <div><dt>Socios activos</dt><dd>{d.activePeople}</dd><Link to="/cuentas">{d.accountsCount} cuentas</Link></div>
              </dl>
            </>
          );
        }}
      </Loaded>
    </>
  );
}

function FirstSteps() {
  return (
    <section className="card">
      <h2>Para empezar a cobrar</h2>
      <ol className="steps">
        <li><Link to="/importar">Importá el padrón</Link> desde tu Excel, o <Link to="/cuentas">cargá los socios a mano</Link>.</li>
        <li><Link to="/categorias">Poné el precio</Link> de cada categoría.</li>
        <li><Link to="/club">Conectá Mercado Pago</Link> para que los socios paguen por link.</li>
        <li><Link to="/cuotas">Emití la cuota del mes</Link>.</li>
      </ol>
    </section>
  );
}
