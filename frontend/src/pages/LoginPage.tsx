import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../features/auth/AuthContext';
import { requestPasswordReset } from '../features/auth/identity';
import { LostAccess } from '../features/auth/LostAccess';
import { PasswordField } from '../features/auth/PasswordField';
import { safeReturn } from '../features/auth/return';
import { mustRestart, type CodeKind } from '../features/auth/twoFactor';
import { ClubLine, Field, Notice } from '../shared/components/ui';
import { useClubColor } from '../shared/hooks/useClubColor';
import { useFieldFocus } from '../shared/hooks/useFieldFocus';
import { useAction } from '../shared/hooks/useQuery';
import { MICLUB } from '../shared/utils/theme';
import { AppCodeField } from './TwoFactorPage';

type Mode = 'login' | 'recover' | 'code';
const TITLES = { login: 'Ingresar', recover: 'Recuperar contraseña', code: 'Escribí tu código' };

export function LoginPage() {
  const { session, signIn } = useAuth();
  const [params] = useSearchParams();
  const [mode, setMode] = useState<Mode>('login');
  const [moved, setMoved] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [sent, setSent] = useState(params.get('listo') ? 'Listo: ya podés ingresar con tu contraseña nueva.' : '');
  const { run, busy, error, setError } = useAction();
  const title = TITLES[mode];
  // Al abrir la página el foco no se mueve; después, sigue a lo que hay que completar.
  const form = useFieldFocus(moved || error ? `${mode}:${error}` : '');
  useEffect(() => { document.title = `${title} | MiClub`; }, [title]);

  if (session) return <Navigate to={safeReturn(params.get('volver')) ?? '/entrar'} replace />;

  const go = (next: Mode) => {
    setMode(next);
    setMoved(true);
    setError('');
    setSent('');
  };

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const address = email.trim();
      if (mode === 'login') {
        if (await signIn(address, password) === 'code') go('code');
      } else {
        // El mensaje es el mismo exista o no la cuenta: no se revela quién está registrado.
        await requestPasswordReset(address);
        setSent('Si hay una cuenta con ese email, te llega un link para elegir otra contraseña.');
      }
    });
  }

  if (mode === 'code') {
    return (
      <Gate>
        <h1>{title}</h1>
        <SecondStep restart={(message) => { setPassword(''); go('login'); setError(message); }} />
      </Gate>
    );
  }
  return (
    <Gate>
      <h1>{title}</h1>
      {/* Pedido el link, no queda nada por completar: volver a mandarlo solo confunde. */}
      <Notice kind="ok">{sent}</Notice>
      {!(mode === 'recover' && sent) && <form ref={form} className="form" onSubmit={submit}>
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

/** Segundo paso: el código de la aplicación o, sin el teléfono, uno de recuperación. */
function SecondStep({ restart }: { restart: (message: string) => void }) {
  const { enterCode } = useAuth();
  const [kind, setKind] = useState<CodeKind>('app');
  const [code, setCode] = useState('');
  const [trust, setTrust] = useState(false);
  const { run, busy, error, setError } = useAction();
  const form = useFieldFocus(`${kind}:${error}`);
  const write = (value: string) => { setCode(value); setError(''); };

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      try {
        await enterCode(kind, code, trust);
      } catch (e) {
        if (mustRestart(e)) return restart((e as Error).message);
        setCode('');
        throw e;
      }
    });
  }

  return (
    <>
      <form ref={form} className="form" onSubmit={submit}>
        {kind === 'app' ? <AppCodeField value={code} onChange={write} /> : (
          <Field label="Código de recuperación" hint="Uno de los que guardaste al activarlo. Cada uno sirve una sola vez.">
            <input className="code" name="recovery" required autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={20} value={code} onChange={(e) => write(e.target.value)} />
          </Field>
        )}
        <label className="choice"><input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} /><span>No volver a pedirlo en este dispositivo por 30 días</span></label>
        <Notice>{error}</Notice>
        <button className="wide" disabled={busy}>{busy ? 'Un momento…' : 'Ingresar'}</button>
      </form>
      <nav aria-label="Otras opciones de ingreso" className="row">
        <button type="button" className="link" onClick={() => { setKind(kind === 'app' ? 'recovery' : 'app'); write(''); }}>{kind === 'app' ? 'Usar un código de recuperación' : 'Usar el código de la aplicación'}</button>
        <button type="button" className="link" onClick={() => restart('')}>Volver</button>
      </nav>
      <details><summary>No tengo el teléfono ni los códigos</summary><LostAccess /></details>
    </>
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
