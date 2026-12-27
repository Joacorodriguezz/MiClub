import { useEffect } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth, useRequest } from '../../features/auth/AuthContext';
import { MemberProvider, useMember } from '../../features/auth/MemberContext';
import { CardIcon, ExitIcon, HomeIcon, ReceiptIcon } from '../../shared/components/icons';
import { Loading, Notice } from '../../shared/components/ui';
import { useClubColor } from '../../shared/hooks/useClubColor';
import { useQuery } from '../../shared/hooks/useQuery';

/** Cuenta del socio: una columna, pensada para el celular. */
export function MemberLayout() {
  const { session } = useAuth();
  if (session === undefined) return <main className="narrow"><Loading /></main>;
  if (!session) return <Navigate to="/ingresar?volver=%2Fsocio" replace />;
  return (
    <MemberProvider
      empty={<MemberEmpty />}
      fallback={({ error, reload }) => (
        <main className="narrow">
          {error ? <><h1>No pudimos abrir tu cuenta</h1><Notice>{error}</Notice><button type="button" onClick={reload}>Reintentar</button></> : <Loading label="Cargando tus clubes…" />}
        </main>
      )}
    >
      <Shell />
    </MemberProvider>
  );
}

function MemberEmpty() {
  const { signOut } = useAuth();
  return (
    <main className="narrow">
      <h1>Todavía no tenés socios vinculados</h1>
      <p>Tu cuenta se vincula con tu club desde un link de invitación. Pedile al club que te mande uno al email con el que ingresaste.</p>
      <p><button type="button" className="secondary" onClick={() => void signOut()}>Salir</button></p>
    </main>
  );
}

function Shell() {
  const { club } = useMember();
  useClubColor(club.color, club.secondaryColor);
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  return (
    <div className="app member">
      <nav className="nav" aria-label="Principal">
        <NavLink to="/socio" end aria-current={pathname === '/socio/pagar' ? 'page' : undefined}><HomeIcon />Inicio</NavLink>
        <NavLink to="/socio/recibos"><ReceiptIcon />Recibos</NavLink>
        <NavLink to="/socio/carnet"><CardIcon />Carnet</NavLink>
      </nav>
      {/* Cambiar de club reinicia la pantalla: ningún dato queda del anterior. */}
      <main id="contenido" tabIndex={-1} key={club.id}><Outlet /></main>
    </div>
  );
}

/** Salir, y volver a la administración para quien además trabaja en un club. */
export function OwnLinks() {
  const { signOut } = useAuth();
  const asUser = useRequest(null);
  const staff = useQuery('staff-clubs', async (signal) =>
    ((await (await asUser('/me/organizations', { signal })).json()) as { organizations: unknown[] }).organizations.length);
  return (
    <div className="own-links no-print">
      {(staff.data ?? 0) > 0 && <Link to="/">Administrar el club</Link>}
      <button type="button" className="link" onClick={() => void signOut()}><ExitIcon />Salir</button>
    </div>
  );
}
