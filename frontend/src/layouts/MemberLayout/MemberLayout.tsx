import { useEffect } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation } from 'react-router-dom';
import { focusOnEntry } from '../../features/auth/entry';
import { useAuth, useRequest } from '../../features/auth/AuthContext';
import { SignOut } from '../../features/auth/SignOut';
import { MemberProvider, useMember } from '../../features/auth/MemberContext';
import { useTwoFactor } from '../../features/auth/useTwoFactor';
import { ClubBar } from '../../shared/components/layout';
import { Loading, Notice } from '../../shared/components/ui';
import { useBottomNav } from '../../shared/hooks/useBottomNav';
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
  return (
    <main className="narrow">
      <h1>Todavía no tenés socios vinculados</h1>
      <p>Tu cuenta se vincula con tu club desde un link de invitación. Pedile al club que te mande uno al email con el que ingresaste.</p>
      <SignOut className="secondary" />
    </main>
  );
}

function Shell() {
  const { club } = useMember();
  useClubColor(club.color, club.secondaryColor);
  const nav = useBottomNav();
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  return (
    <div className="app member">
      <nav ref={nav} className="nav" aria-label="Principal">
        <Link to="/socio" aria-current={pathname === '/socio' || pathname === '/socio/pagar' ? 'page' : undefined}>Inicio</Link>
        <NavLink to="/socio/recibos">Recibos</NavLink>
        <NavLink to="/socio/carnet">Carnet</NavLink>
        <NavLink to="/socio/ayuda">Ayuda</NavLink>
      </nav>
      {/* El inicio y el carnet ya tienen el nombre del club en grande. */}
      {pathname !== '/socio' && pathname !== '/socio/carnet' && <ClubBar name={club.name} />}
      {/* Cambiar de club reinicia la pantalla: ningún dato queda del anterior. */}
      <main ref={focusOnEntry} id="contenido" tabIndex={-1} key={club.id}><Outlet /></main>
    </div>
  );
}

/** El ingreso en dos pasos, salir, y volver a la administración para quien además trabaja en un club. */
export function OwnLinks() {
  const asUser = useRequest(null);
  const staff = useQuery('staff-clubs', async (signal) =>
    ((await (await asUser('/me/organizations', { signal })).json()) as { organizations: unknown[] }).organizations.length);
  const { offered } = useTwoFactor();
  return (
    <div className="own-links no-print">
      {offered && <Link to="/socio/ingreso">Ingreso en dos pasos</Link>}
      {(staff.data ?? 0) > 0 && <Link to="/">Administrar el club</Link>}
      <SignOut />
    </div>
  );
}
