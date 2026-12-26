import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth, useRequest } from '../features/auth/AuthContext';
import { request } from '../shared/api/client';
import { Field, Loading, Notice } from '../shared/components/ui';
import { useAction, useQuery } from '../shared/hooks/useQuery';
import { Gate } from './LoginPage';

const KEY = 'miclub.invitation';

interface Preview { kind: 'STAFF' | 'MEMBER'; organizationName: string; email: string; firstName: string | null; accountExists: boolean }

/**
 * Link de invitación (`/invitacion#<token>`). El token viaja en el fragmento: no llega a
 * ningún servidor ni queda en logs. Se guarda en esta pestaña mientras la persona ingresa
 * (si ya tiene cuenta) y se borra al aceptar.
 */
export function InvitationPage() {
  const [token] = useState(() => {
    const fromLink = window.location.hash.slice(1);
    if (fromLink) sessionStorage.setItem(KEY, fromLink);
    return fromLink || sessionStorage.getItem(KEY) || '';
  });
  useEffect(() => {
    document.title = 'Invitación | MiClub';
    if (window.location.hash) window.history.replaceState(null, '', window.location.pathname);
  }, []);
  const { session, signIn, signOut } = useAuth();
  const authed = useRequest(null);
  const [password, setPassword] = useState('');
  const [accepted, setAccepted] = useState(false);
  const { run, busy, error } = useAction();
  const preview = useQuery(token ? `invitation:${token}` : null, async (signal) =>
    (await (await request('/public/invitations/preview', { method: 'POST', body: { token }, signal })).json()) as Preview);

  if (accepted) return <Navigate to="/entrar" replace />;
  const data = preview.data;
  const mine = session && data && session.user.email.toLowerCase() === data.email.toLowerCase();

  function accept(event: FormEvent) {
    event.preventDefault();
    if (!data) return;
    void run(async () => {
      if (data.accountExists) {
        await authed('/public/invitations/accept', { method: 'POST', body: { token } });
      } else {
        await request('/public/invitations/accept', { method: 'POST', body: { token, password, name: data.email.split('@')[0] } });
        await signIn(data.email, password);
      }
      sessionStorage.removeItem(KEY);
      setAccepted(true);
    });
  }

  return (
    <Gate>
      <h1>Te invitaron a MiClub</h1>
      {!token && <><Notice>El link está incompleto. Pedile al club que te mande la invitación otra vez.</Notice><p><Link className="button" to="/ingresar">Ir a ingresar</Link></p></>}
      {token && preview.error && <Notice>{preview.error}</Notice>}
      {token && !data && !preview.error && <Loading />}
      {data && (
        <form className="form" onSubmit={accept}>
          <p>
            <strong>{data.organizationName}</strong>{' '}
            {data.kind === 'STAFF' ? 'te suma al equipo que administra el club.' : `te da acceso a las cuotas de ${data.firstName ?? 'tu cuenta'}.`}
          </p>
          <p className="muted">La invitación es para <strong>{data.email}</strong>.</p>
          {data.accountExists ? (
            mine ? (
              <button className="wide" disabled={busy}>{busy ? 'Un momento…' : 'Aceptar invitación'}</button>
            ) : session ? (
              <>
                <Notice kind="info">Ingresaste con otra cuenta ({session.user.email}). Salí e ingresá con {data.email} para aceptar.</Notice>
                <button type="button" className="wide secondary" onClick={() => void signOut()}>Salir</button>
              </>
            ) : (
              <>
                <Notice kind="info">Ya tenés una cuenta con ese email: ingresá para aceptar la invitación.</Notice>
                <Link className="button wide" to={`/ingresar?volver=${encodeURIComponent('/invitacion')}`}>Ingresar</Link>
              </>
            )
          ) : (
            <>
              <Field label="Elegí tu contraseña" hint="Al menos 10 caracteres.">
                <input type="password" name="password" required minLength={10} maxLength={128} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </Field>
              <button className="wide" disabled={busy}>{busy ? 'Un momento…' : 'Crear mi cuenta y aceptar'}</button>
            </>
          )}
          <Notice>{error}</Notice>
        </form>
      )}
    </Gate>
  );
}
