import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { resetPassword } from '../features/auth/identity';
import { Field, Notice } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import { Gate } from './LoginPage';

/**
 * Destino del link de recuperación. El token viaja en el fragmento (`#…`): el navegador no lo
 * manda en ningún pedido, así que no queda en logs ni en el `Referer`. Se saca de la dirección
 * apenas se lee.
 */
export function ResetPage() {
  const [token] = useState(() => window.location.hash.slice(1));
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const { run, busy, error } = useAction();
  useEffect(() => {
    document.title = 'Elegí una contraseña nueva | MiClub';
    if (window.location.hash) window.history.replaceState(null, '', window.location.pathname);
  }, []);
  if (done) return <Navigate to="/ingresar?listo=1" replace />;
  return (
    <Gate>
      <h1>Elegí una contraseña nueva</h1>
      {!token ? (
        <>
          <Notice>El link está incompleto. Pedí uno nuevo desde «Olvidé mi contraseña».</Notice>
          <p><Link className="button" to="/ingresar">Ir a ingresar</Link></p>
        </>
      ) : (
        <form className="form" onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void run(async () => { await resetPassword(token, password); setDone(true); });
        }}>
          <Field label="Contraseña nueva" hint="Al menos 10 caracteres. Al cambiarla se cierran las demás sesiones.">
            <input type="password" name="password" required minLength={10} maxLength={128} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Notice>{error}</Notice>
          <button className="wide" disabled={busy}>{busy ? 'Un momento…' : 'Guardar contraseña'}</button>
        </form>
      )}
    </Gate>
  );
}
