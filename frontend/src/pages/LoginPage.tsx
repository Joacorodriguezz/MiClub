import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../features/auth/AuthContext';
import { requestPasswordReset } from '../features/auth/identity';
import { safeReturn } from '../features/auth/return';
import { Crest, Field, Notice, Stub } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';

type Mode = 'login' | 'recover';
const TITLES = { login: 'Ingresar', recover: 'Recuperar contraseña' };

export function LoginPage() {
  const { session, signIn } = useAuth();
  const [params] = useSearchParams();
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [sent, setSent] = useState(params.get('listo') ? 'Listo: ya podés ingresar con tu contraseña nueva.' : '');
  const { run, busy, error, setError } = useAction();
  const title = TITLES[mode];
  useEffect(() => { document.title = `${title} | MiClub`; }, [title]);

  if (session) return <Navigate to={safeReturn(params.get('volver')) ?? '/entrar'} replace />;

  const go = (next: Mode) => {
    setMode(next);
    setError('');
    setSent('');
  };

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const address = email.trim();
      if (mode === 'login') {
        await signIn(address, password);
      } else {
        // El mensaje es el mismo exista o no la cuenta: no se revela quién está registrado.
        await requestPasswordReset(address);
        setSent('Si hay una cuenta con ese email, te llega un link para elegir otra contraseña.');
      }
    });
  }

  return (
    <Gate>
      <h1>{title}</h1>
      <form className="form" onSubmit={submit}>
        <Field label="Email" hint={mode === 'recover' ? 'Te mandamos un link para elegir otra contraseña.' : undefined}>
          <input type="email" name="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        {mode === 'login' && (
          <Field label="Contraseña">
            <input type="password" name="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
        )}
        <Notice>{error}</Notice>
        <Notice kind="ok">{sent}</Notice>
        <button className="wide" disabled={busy}>{busy ? 'Un momento…' : mode === 'recover' ? 'Enviar link' : title}</button>
      </form>
      <nav aria-label="Otras opciones de ingreso">
        {mode === 'recover' && <button type="button" className="link" onClick={() => go('login')}>Ya tengo cuenta</button>}
        {mode === 'login' && <button type="button" className="link" onClick={() => go('recover')}>Olvidé mi contraseña</button>}
      </nav>
    </Gate>
  );
}

/** Portada: la cancha vista desde arriba y un cupón cobrado, que es de lo que se trata. */
export function Gate({ children }: { children: ReactNode }) {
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
