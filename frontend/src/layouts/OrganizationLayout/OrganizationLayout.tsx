import { useState, type FormEvent } from 'react';
import { NavLink, Navigate, Outlet } from 'react-router-dom';
import { ClubProvider, useAuth, useClub, useRequest } from '../../features/auth/AuthContext';
import { Field, Notice } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';

const LINKS = [
  ['/', 'Panel'], ['/cuentas', 'Socios'], ['/cuotas', 'Cuotas'], ['/cobranza', 'Cobranza'],
  ['/transferencias', 'Transferencias'], ['/categorias', 'Categorías'], ['/club', 'Club'],
] as const;

export function OrganizationLayout() {
  const { session, recovering } = useAuth();
  if (session === undefined) return <main className="narrow"><p role="status">Cargando…</p></main>;
  if (!session || recovering) return <Navigate to="/ingresar" replace />;
  return (
    <ClubProvider
      empty={(created) => <NewClub created={created} />}
      fallback={({ error, reload }) => (
        <main className="narrow">
          <h1>MiClub</h1>
          {error ? <><Notice>{error}</Notice><button type="button" onClick={reload}>Reintentar</button></> : <p role="status">Cargando tus clubes…</p>}
        </main>
      )}
    >
      <Shell />
    </ClubProvider>
  );
}

function Shell() {
  const { club, clubs, selectClub } = useClub();
  const { supabase } = useAuth();
  return (
    <>
      <a className="skip" href="#contenido">Ir al contenido</a>
      <header className="top">
        <div>
          {clubs.length > 1 ? (
            <select aria-label="Club" value={club.id} onChange={(e) => selectClub(e.target.value)}>
              {clubs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          ) : <strong>{club.name}</strong>}
          <button type="button" className="link" onClick={() => void supabase?.auth.signOut()}>Salir</button>
        </div>
        <nav aria-label="Principal">
          {LINKS.map(([to, label]) => <NavLink key={to} to={to} end={to === '/'}>{label}</NavLink>)}
        </nav>
      </header>
      {/* Cambiar de club reinicia la pantalla: ningún dato queda del anterior. */}
      <main id="contenido" key={club.id}><Outlet /></main>
    </>
  );
}

export function NewClub({ created }: { created: (id: string) => void }) {
  const request = useRequest(null);
  const [name, setName] = useState('');
  const { run, busy, error } = useAction();
  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const response = await request('/organizations', { method: 'POST', body: { name } });
      created(((await response.json()) as { id: string }).id);
    });
  }
  return (
    <main className="narrow">
      <h1>Creá tu club</h1>
      <p className="muted">Vas a quedar como dueño. Si tu club ya usa MiClub, pedile a quien lo administra que te sume con tu email.</p>
      <form className="card form" onSubmit={submit}>
        <Field label="Nombre del club"><input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Notice>{error}</Notice>
        <button disabled={busy}>Crear club</button>
      </form>
    </main>
  );
}
