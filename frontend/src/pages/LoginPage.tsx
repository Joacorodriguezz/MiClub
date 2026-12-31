import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../features/auth/AuthContext';
import { requestPasswordReset } from '../features/auth/identity';
import { PasswordField } from '../features/auth/PasswordField';
import { safeReturn } from '../features/auth/return';
import { ClubLine, Field, Notice } from '../shared/components/ui';
import { useClubColor } from '../shared/hooks/useClubColor';
import { useAction } from '../shared/hooks/useQuery';
import { MICLUB } from '../shared/utils/theme';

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
      {/* Pedido el link, no queda nada por completar: volver a mandarlo solo confunde. */}
      <Notice kind="ok">{sent}</Notice>
      {!(mode === 'recover' && sent) && <form className="form" onSubmit={submit}>
        <Field label="Email" hint={mode === 'recover' ? 'Te mandamos un link para elegir otra contraseña.' : undefined}>
          <input type="email" name="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        {mode === 'login' && (
          <PasswordField label="Contraseña" value={password} onChange={setPassword} />
        )}
        <Notice>{error}</Notice>
        <button className="wide" disabled={busy}>{busy ? 'Un momento…' : mode === 'recover' ? 'Enviar link' : title}</button>
      </form>}
      <nav aria-label="Otras opciones de ingreso">
        {mode === 'recover' && <button type="button" className="link" onClick={() => go('login')}>Volver a ingresar</button>}
        {mode === 'login' && <button type="button" className="link" onClick={() => go('recover')}>Olvidé mi contraseña</button>}
      </nav>
      {mode === 'login' && <p className="muted">¿Es tu primera vez? Entrá con el link de invitación que te mandó tu club.</p>}
    </Gate>
  );
}

/** Marco de ingreso e invitaciones. Todavía no se sabe de qué club es la persona. */
export function Gate({ children }: { children: ReactNode }) {
  useClubColor(MICLUB.color, MICLUB.secondaryColor);
  return (
    <div className="gate">
      <header><ClubLine name="MiClub" letters="MC" /></header>
      <main>{children}</main>
    </div>
  );
}
