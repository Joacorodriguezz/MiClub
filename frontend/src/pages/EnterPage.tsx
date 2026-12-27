import { Link, Navigate } from 'react-router-dom';
import { useAuth, useRequest } from '../features/auth/AuthContext';
import { SignOut } from '../features/auth/SignOut';
import { Loading, Notice } from '../shared/components/ui';
import { useQuery } from '../shared/hooks/useQuery';

/**
 * Después de ingresar cada persona va a su lugar: administración, cuenta de socio o, si es
 * las dos cosas, elige. Lo decide la API (membresías y vínculos), no el navegador.
 */
export function EnterPage() {
  const { session } = useAuth();
  const asUser = useRequest(null);
  const places = useQuery(session ? `places:${session.user.id}` : null, async (signal) => {
    const [staff, member] = await Promise.all([
      asUser('/me/organizations', { signal }).then((r) => r.json() as Promise<{ organizations: unknown[] }>),
      asUser('/me/member-clubs', { signal }).then((r) => r.json() as Promise<{ clubs: unknown[] }>),
    ]);
    return { staff: staff.organizations.length > 0, member: member.clubs.length > 0 };
  });
  if (session === null) return <Navigate to="/ingresar" replace />;
  if (places.error) {
    return (
      <main className="narrow">
        <h1>No pudimos abrir tu cuenta</h1>
        <Notice>{places.error}</Notice>
        <div className="row"><button type="button" onClick={places.reload}>Reintentar</button><SignOut className="secondary" icon={false} /></div>
      </main>
    );
  }
  if (!places.data) return <main className="narrow"><Loading label="Abriendo tu cuenta…" /></main>;
  const { staff, member } = places.data;
  if (staff && member) {
    return (
      <main className="narrow">
        <h1>¿A dónde querés ir?</h1>
        <p className="muted">Tu cuenta administra un club y también es la de un socio.</p>
        <p><Link className="button wide" to="/">Administrar el club</Link></p>
        <p><Link className="button wide secondary" to="/socio">Ver mis cuotas</Link></p>
      </main>
    );
  }
  // Sin ningún lugar todavía: se ofrece crear el primer club, que es lo que hacía la administración.
  return <Navigate to={member ? '/socio' : '/'} replace />;
}
