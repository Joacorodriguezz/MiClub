import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../features/auth/AuthContext';
import { Crest, Field, Notice, Stub } from '../shared/components/ui';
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
  const title = recovering ? 'Elegí una contraseña nueva' : TITLES[mode];
  useEffect(() => { document.title = `${title} | MiClub`; }, [title]);

  if (!supabase) {
    return (
      <Gate>
        <h1>Ingresar</h1>
        <Notice>
          El ingreso no está configurado en este ambiente: faltan VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY.
        </Notice>
      </Gate>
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

  return (
    <Gate>
      <h1>{title}</h1>
      <form className="form" onSubmit={submit}>
        {!recovering && (
          <Field label="Email" hint={mode === 'recover' ? 'Te mandamos un link para elegir otra contraseña.' : undefined}>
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
        <button className="wide" disabled={busy}>
          {busy ? 'Un momento…' : recovering ? 'Guardar contraseña' : mode === 'recover' ? 'Enviar link' : title}
        </button>
      </form>
      {!recovering && (
        <nav aria-label="Otras opciones de ingreso">
          {mode !== 'login' && <button type="button" className="link" onClick={() => go('login')}>Ya tengo cuenta</button>}
          {mode === 'login' && <button type="button" className="link" onClick={() => go('recover')}>Olvidé mi contraseña</button>}
          {mode !== 'register' && <button type="button" className="link" onClick={() => go('register')}>Crear una cuenta para mi club</button>}
        </nav>
      )}
    </Gate>
  );
}

/** Portada: la cancha vista desde arriba y un cupón cobrado, que es de lo que se trata. */
function Gate({ children }: { children: ReactNode }) {
  return (
    <div className="gate">
      <header className="pitch">
        <svg className="lines" viewBox="0 0 600 800" preserveAspectRatio="xMidYMid slice" fill="none" stroke="#fff" strokeOpacity="0.13" strokeWidth="5" aria-hidden="true">
          <path d="M-10 560h620M175 -10v150h250V-10M250 -10v60h100v-60M235 140a75 75 0 0 0 130 0" />
          <circle cx="300" cy="560" r="130" /><circle cx="300" cy="560" r="5" />
        </svg>
        <div className="brand"><Crest name="Mi Club" size={40} />MiClub</div>
        <div>
          <p className="claim">El padrón y las cuotas de tu club, sin planillas perdidas.</p>
          <div className="ticket" aria-hidden="true">
            <Stub year={2026} month={8} tone="ok" />
            <div className="ticket-body">
              <p><strong>Sosa, Marta</strong><small>Cuota de agosto</small><span className="money strong">$ 15.000,00</span></p>
              <span className="stamp">Pagado</span>
            </div>
          </div>
        </div>
      </header>
      <main className="door">{children}</main>
    </div>
  );
}
