import { useState, type FormEvent } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../features/auth/AuthContext';
import { Field, Notice } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';

type Mode = 'login' | 'register' | 'recover';
const TITLES = { login: 'Ingresar', register: 'Crear cuenta', recover: 'Recuperar contraseña' };

export function LoginPage() {
  const { supabase, session, recovering, finishRecovery } = useAuth();
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [sent, setSent] = useState('');
  const { run, busy, error, setError } = useAction();

  if (!supabase) {
    return (
      <main className="narrow">
        <h1>MiClub</h1>
        <Notice>
          El ingreso no está configurado en este ambiente: faltan VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY.
        </Notice>
      </main>
    );
  }
  if (session && !recovering) return <Navigate to="/" replace />;

  const go = (next: Mode) => {
    setMode(next);
    setError('');
    setSent('');
  };

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const auth = supabase!.auth;
      const address = email.trim();
      if (recovering) {
        const { error: failed } = await auth.updateUser({ password });
        if (failed) throw new Error('No se pudo cambiar la contraseña. Pedí un link nuevo o elegí otra.');
        finishRecovery();
      } else if (mode === 'login') {
        const { error: failed } = await auth.signInWithPassword({ email: address, password });
        if (failed) {
          throw new Error(failed.code === 'email_not_confirmed'
            ? 'Falta confirmar tu email. Revisá tu casilla.'
            : failed.status === 400 ? 'El email o la contraseña no coinciden.' : 'No se pudo ingresar. Probá de nuevo.');
        }
      } else if (mode === 'register') {
        const { data, error: failed } = await auth.signUp({
          email: address, password, options: { emailRedirectTo: window.location.origin },
        });
        if (failed) throw new Error(failed.code === 'weak_password' ? 'Elegí una contraseña más larga.' : 'No se pudo crear la cuenta. Probá de nuevo.');
        if (!data.session) setSent('Te mandamos un email para confirmar la cuenta. Abrilo y volvé a ingresar.');
      } else {
        // El mensaje es el mismo exista o no la cuenta: no se revela quién está registrado.
        await auth.resetPasswordForEmail(address, { redirectTo: `${window.location.origin}/ingresar` });
        setSent('Si hay una cuenta con ese email, te llega un link para elegir otra contraseña.');
      }
    });
  }

  const title = recovering ? 'Elegí una contraseña nueva' : TITLES[mode];
  return (
    <main className="narrow">
      <h1>MiClub</h1>
      <p className="muted">El padrón y las cuotas de tu club, en un solo lugar.</p>
      <form className="card form" onSubmit={submit}>
        <h2>{title}</h2>
        {!recovering && (
          <Field label="Email">
            <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
        )}
        {(recovering || mode !== 'recover') && (
          <Field label="Contraseña" hint={recovering || mode === 'register' ? 'Al menos 8 caracteres.' : undefined}>
            <input type="password" required minLength={recovering || mode === 'register' ? 8 : undefined}
              autoComplete={recovering || mode === 'register' ? 'new-password' : 'current-password'}
              value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
        )}
        <Notice>{error}</Notice>
        <Notice kind="ok">{sent}</Notice>
        <button disabled={busy}>{recovering ? 'Guardar contraseña' : mode === 'recover' ? 'Enviar link' : title}</button>
      </form>
      {!recovering && (
        <p className="row">
          {mode !== 'login' && <button type="button" className="link" onClick={() => go('login')}>Ya tengo cuenta</button>}
          {mode !== 'register' && <button type="button" className="link" onClick={() => go('register')}>Crear una cuenta</button>}
          {mode !== 'recover' && <button type="button" className="link" onClick={() => go('recover')}>Olvidé mi contraseña</button>}
        </p>
      )}
    </main>
  );
}
