import { useEffect } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth, useRequest } from '../../features/auth/AuthContext';
import { MemberProvider, useMember } from '../../features/auth/MemberContext';
import { Crest, Loading, Notice } from '../../shared/components/ui';
import { useClubColor } from '../../shared/hooks/useClubColor';
import { useQuery } from '../../shared/hooks/useQuery';

/** Pantallas del socio: sobrias, de una columna y pensadas para el celular. */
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
  const { club, clubs, selectClub } = useMember();
  const { signOut } = useAuth();
  useClubColor(club.color);
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  const asUser = useRequest(null);
  // Quien además administra un club ve el atajo para pasar a esa pantalla.
  const staff = useQuery('staff-clubs', async (signal) =>
    ((await (await asUser('/me/organizations', { signal })).json()) as { organizations: unknown[] }).organizations.length);
  return (
    <div className="pay member">
      <header className="pay-club">
        <Crest name={club.name} size={40} />
        {clubs.length > 1 ? (
          <select aria-label="Club" value={club.id} onChange={(e) => selectClub(e.target.value)}>
            {clubs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        ) : <p>{club.name}</p>}
      </header>
      {/* Cambiar de club reinicia la pantalla: ningún dato queda del anterior. */}
      <main id="contenido" tabIndex={-1} key={club.id} className="member-page"><Outlet /></main>
      <nav className="member-nav" aria-label="Principal">
        <NavLink to="/socio" end>Inicio</NavLink>
        <NavLink to="/socio/pagos">Mis pagos</NavLink>
        {(staff.data ?? 0) > 0 && <Link to="/">Administrar</Link>}
        <button type="button" className="link" onClick={() => void signOut()}>Salir</button>
      </nav>
    </div>
  );
}
