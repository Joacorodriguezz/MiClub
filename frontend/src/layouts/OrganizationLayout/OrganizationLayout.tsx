import { useEffect, useState, type FormEvent } from 'react';
import { NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { ClubProvider, useAuth, useClub, useRequest } from '../../features/auth/AuthContext';
import { ColorField, type ClubColors } from '../../features/organizations/ColorField';
import { AccessProvider, useAccess } from '../../features/permissions/AccessContext';
import { ClubIcon, DebtsIcon, ExitIcon, HomeIcon, PeopleIcon } from '../../shared/components/icons';
import { ClubLine, Field, Loading, Notice } from '../../shared/components/ui';
import { useClubColor } from '../../shared/hooks/useClubColor';
import { useAction } from '../../shared/hooks/useQuery';

const NAV = [
  { to: '/', label: 'Inicio', Icon: HomeIcon, permission: 'finance.view', also: [] },
  { to: '/deudores', label: 'Deudores', Icon: DebtsIcon, permission: 'finance.view', also: [] },
  { to: '/cuentas', label: 'Socios', Icon: PeopleIcon, permission: 'members.view', also: [] },
  // Todo lo que no es de todos los días se abre desde «El club».
  { to: '/club', label: 'El club', Icon: ClubIcon, permission: null, also: ['/cuotas', '/transferencias', '/categorias', '/importar', '/mercado-pago'] },
];

export function OrganizationLayout() {
  const { session } = useAuth();
  if (session === undefined) return <main className="narrow"><Loading /></main>;
  if (!session) return <Navigate to="/ingresar" replace />;
  return (
    <ClubProvider
      empty={(created) => <main className="narrow"><NewClub created={created} /></main>}
      fallback={({ error, reload }) => (
        <main className="narrow">
          {error ? <><h1>No pudimos abrir tu club</h1><Notice>{error}</Notice><button type="button" onClick={reload}>Reintentar</button><p><SignOut /></p></> : <Loading label="Cargando tus clubes…" />}
        </main>
      )}
    >
      <AccessProvider><Shell /></AccessProvider>
    </ClubProvider>
  );
}

function Shell() {
  const { club } = useClub();
  const { can } = useAccess();
  useClubColor(club.color, club.secondaryColor);
  const { pathname } = useLocation();
  const screen = pathname.split('/')[1];
  // Al cambiar de pantalla se arranca desde arriba. Entre la lista y su ficha, la posición la cuida `Split`.
  useEffect(() => { window.scrollTo(0, 0); }, [screen]);
  return (
    <div className="app">
      <a className="skip" href="#contenido">Ir al contenido</a>
      <nav className="nav" aria-label="Principal">
        <ClubSwitch />
        {NAV.filter((n) => !n.permission || can(n.permission)).map(({ to, label, Icon, also }) => (
          <NavLink key={to} to={to} end={to === '/'} aria-current={also.some((a) => pathname.startsWith(a)) ? 'page' : undefined}><Icon />{label}</NavLink>
        ))}
        <SignOut className="leave" />
      </nav>
      {/* Cambiar de club reinicia la pantalla: ningún dato queda del anterior. */}
      <main id="contenido" tabIndex={-1} key={club.id}><Outlet /></main>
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

export function SignOut({ className = 'link' }: { className?: string }) {
  const { signOut } = useAuth();
  return <button type="button" className={className} onClick={() => void signOut()}><ExitIcon />Salir</button>;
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
