import { focusOnEntry } from '../../features/auth/entry';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { ClubProvider, useAuth, useClub, useRequest } from '../../features/auth/AuthContext';
import { SignOut } from '../../features/auth/SignOut';
import { ColorField, type ClubColors } from '../../features/organizations/ColorField';
import { AccessProvider, useAccess } from '../../features/permissions/AccessContext';
import { ClubBar } from '../../shared/components/layout';
import { ClubLine, Field, Loading, Notice } from '../../shared/components/ui';
import { useBottomNav } from '../../shared/hooks/useBottomNav';
import { useClubColor } from '../../shared/hooks/useClubColor';
import { useAction } from '../../shared/hooks/useQuery';

interface Item { to: string; label: string; permission: string | null; also?: string[]; phone?: boolean }
/** Los `phone` van también en la barra del celular; el resto se abre desde «Más». Planteles va en la barra para el DT, que no ve la plata. */
const NAV: Item[] = [
  { to: '/', label: 'Inicio', permission: 'finance.view', phone: true },
  { to: '/deudores', label: 'Deudores', permission: 'finance.view', phone: true },
  { to: '/socios', label: 'Socios', permission: 'members.view', phone: true, also: ['/cuentas'] },
  { to: '/cuotas', label: 'Cuotas', permission: 'billing.issue' },
  { to: '/transferencias', label: 'Transferencias', permission: 'transfers.reconcile' },
  { to: '/disciplinas', label: 'Disciplinas', permission: 'members.view' },
  { to: '/planteles', label: 'Planteles', permission: 'squad.view' },
  { to: '/club', label: 'Configuración', permission: null, also: ['/categorias', '/descuentos', '/importar', '/mercado-pago'] },
];
const MORE: Item = { to: '/club', label: 'Más', permission: null, also: ['/cuotas', '/transferencias', '/disciplinas', '/planteles', '/categorias', '/descuentos', '/importar', '/mercado-pago'] };

export function OrganizationLayout() {
  const { session } = useAuth();
  if (session === undefined) return <main className="narrow"><Loading /></main>;
  if (!session) return <Navigate to="/ingresar" replace />;
  return (
    <ClubProvider
      empty={(created) => <main className="narrow"><NewClub created={created} /></main>}
      fallback={({ error, reload }) => (
        <main className="narrow">
          {error ? <><h1>No pudimos abrir tu club</h1><Notice>{error}</Notice><button type="button" onClick={reload}>Reintentar</button><div className="row"><SignOut /></div></> : <Loading label="Cargando tus clubes…" />}
        </main>
      )}
    >
      <AccessProvider><Shell /></AccessProvider>
    </ClubProvider>
  );
}

function Shell() {
  const { club } = useClub();
  const { can, pendingTransfers, transfersEnabled } = useAccess();
  useClubColor(club.color, club.secondaryColor);
  const { pathname } = useLocation();
  const screen = pathname.split('/')[1];
  const nav = useBottomNav();
  // Al cambiar de pantalla se arranca desde arriba. Entre la lista y su ficha, la posición la cuida `Split`.
  useEffect(() => { window.scrollTo(0, 0); }, [screen]);
  const current = ({ to, also = [] }: Item) => ([to, ...also].some((a) => (a === '/' ? pathname === a : pathname.startsWith(a))) ? 'page' as const : undefined);
  return (
    <div className="app">
      <a className="skip" href="#contenido">Ir al contenido</a>
      <nav ref={nav} className="nav" aria-label="Principal">
        <ClubSwitch />
        {NAV.filter((n) => (!n.permission || can(n.permission)) && (n.to !== '/transferencias' || transfersEnabled || pendingTransfers > 0)).map((n) => (
          <Link key={n.to} to={n.to} className={n.phone || (n.to === '/planteles' && !can('finance.view')) ? undefined : 'wide-item'} aria-current={current(n)}>
            {n.label}{n.to === '/transferencias' && pendingTransfers > 0 && <span className="count"><span aria-hidden="true">{pendingTransfers}</span><span className="sr">, {pendingTransfers} sin identificar</span></span>}
          </Link>
        ))}
        <Link to={MORE.to} className="narrow-item" aria-current={current(MORE)}>{MORE.label}</Link>
        <SignOut className="leave" />
      </nav>
      <ClubBar name={club.name} />
      {/* Cambiar de club reinicia la pantalla: ningún dato queda del anterior. */}
      <main ref={focusOnEntry} id="contenido" tabIndex={-1} key={club.id}><Outlet /></main>
    </div>
  );
}

/** Pantallas de una columna. Inicio, deudores y socios arman su propia estructura. */
export const Page = () => <div className="page"><Outlet /></div>;

export function ClubSwitch() {
  const { club, clubs, selectClub } = useClub();
  const navigate = useNavigate();
  return (
    <ClubLine name={club.name} clubs={clubs} value={club.id} onChange={(id) => {
      // La dirección puede apuntar a una cuenta o a un filtro del club anterior.
      navigate('/');
      selectClub(id);
    }} />
  );
}

export function NewClub({ created }: { created: (id: string) => void }) {
  const request = useRequest(null);
  const [name, setName] = useState('');
  const [colors, setColors] = useState<ClubColors>({ color: null, secondaryColor: null });
  const { run, busy, error } = useAction();
  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const response = await request('/organizations', { method: 'POST', body: { name, color: colors.color ?? undefined, secondaryColor: colors.secondaryColor ?? undefined } });
      created(((await response.json()) as { id: string }).id);
    });
  }
  return (
    <>
      <h1>Creá tu club</h1>
      <p className="muted">Vas a quedar como dueño. Si tu club ya usa MiClub, pedile a quien lo administra que te sume con tu email.</p>
      <form className="sheet form" onSubmit={submit}>
        <Field label="Nombre del club" hint="Es el nombre que van a ver los socios cuando paguen.">
          <input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <ColorField name={name} value={colors} onChange={setColors} />
        <Notice>{error}</Notice>
        <button disabled={busy}>{busy ? 'Creando…' : 'Crear club'}</button>
      </form>
    </>
  );
}
