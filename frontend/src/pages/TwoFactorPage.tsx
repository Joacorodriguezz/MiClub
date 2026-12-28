import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useAuth } from '../features/auth/AuthContext';
import { LostAccess } from '../features/auth/LostAccess';
import { PasswordField } from '../features/auth/PasswordField';
import { confirmEnrollment, disableTwoFactor, groupKey, newRecoveryCodes, startEnrollment, type Enrollment } from '../features/auth/twoFactor';
import { useTwoFactor } from '../features/auth/useTwoFactor';
import { CopyButton } from '../shared/components/CopyButton';
import { Dialog } from '../shared/components/Dialog';
import { Done, Empty, PageHeader, SETTINGS } from '../shared/components/layout';
import { Qr } from '../shared/components/Qr';
import { Field, Loaded, Notice, Section } from '../shared/components/ui';
import { useFieldFocus } from '../shared/hooks/useFieldFocus';
import { useAction } from '../shared/hooks/useQuery';
import { saveFile } from '../shared/utils/download';

export const ClubTwoFactorPage = () => <TwoFactorPage back={SETTINGS} />;
export const MemberTwoFactorPage = () => <div className="page"><TwoFactorPage back={{ to: '/socio', label: 'Inicio' }} /></div>;

type View = 'status' | 'setup' | 'codes';

/** Ingreso en dos pasos de la cuenta propia. Es de la persona, no del club: vale para todos los clubes en los que esté. */
function TwoFactorPage({ back }: { back: { to: string; label: string } }) {
  const { session, forgetToken } = useAuth();
  const { query } = useTwoFactor();
  const [view, setView] = useState<View>('status');
  const [asking, setAsking] = useState<'codes' | 'disable' | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [done, setDone] = useState('');
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => { if (done) result.current?.focus(); }, [done]);

  const changed = (message: string) => {
    // Activar o desactivar cambia la sesión en el servidor: el próximo pedido usa un token nuevo.
    forgetToken();
    query.reload();
    // Junto con el resultado: con el diálogo abierto, el resto de la página no puede recibir el foco.
    setAsking(null);
    setView('status');
    setDone(message);
  };

  return (
    <>
      <PageHeader title="Ingreso en dos pasos" back={back}><p>Además de tu contraseña, un código de tu teléfono.</p></PageHeader>
      <div ref={result} tabIndex={-1} className="result"><Done>{done}</Done></div>
      <Loaded query={query}>
        {({ available, enabled }) => {
          if (view === 'setup') {
            return (
              <Setup email={session!.user.email} cancel={() => setView('status')}
                finish={() => changed('Listo. El código que usaste no sirve otra vez: si vas a ingresar ahora, esperá a que la aplicación muestre el siguiente.')} />
            );
          }
          if (view === 'codes') {
            return (
              <Step title="Tus códigos nuevos">
                <p>Los anteriores ya no sirven.</p>
                <RecoveryCodes codes={codes} email={session!.user.email} action="Listo" next={() => { setView('status'); setDone('Tus códigos de recuperación son los nuevos.'); }} />
              </Step>
            );
          }
          if (enabled) {
            return (
              <>
                <p><b>Está activo.</b> Cuando ingresás, te pedimos la contraseña y el código que muestra tu aplicación.</p>
                <div className="actions">
                  <button type="button" className="secondary" onClick={() => { setDone(''); setAsking('codes'); }}>Pedir códigos de recuperación nuevos</button>
                  <button type="button" className="secondary" onClick={() => { setDone(''); setAsking('disable'); }}>Desactivar</button>
                </div>
                <Section title="Si perdés el teléfono"><p>Ingresá con uno de tus códigos de recuperación y desactivalo desde acá. Con el teléfono nuevo lo volvés a activar.</p><LostAccess /></Section>
              </>
            );
          }
          if (!available) return <Empty title="Todavía no está disponible">Por ahora se ingresa solo con la contraseña.</Empty>;
          return (
            <>
              <p>Si alguien averigua tu contraseña, igual no puede entrar a tu cuenta. Es opcional y lo podés desactivar cuando quieras.</p>
              <p>Hace falta una aplicación de códigos en el teléfono, como Google Authenticator o Microsoft Authenticator. Son gratis y funcionan sin internet.</p>
              <p><button type="button" onClick={() => { setDone(''); setView('setup'); }}>Activar</button></p>
            </>
          );
        }}
      </Loaded>
      {asking === 'codes' && (
        <PasswordDialog title="Códigos de recuperación nuevos" action="Pedir códigos nuevos" close={() => setAsking(null)}
          run={async (password) => { setCodes(await newRecoveryCodes(password)); setAsking(null); setView('codes'); }}>
          Los que tenés guardados dejan de servir en el momento.
        </PasswordDialog>
      )}
      {asking === 'disable' && (
        <PasswordDialog title="Desactivar el ingreso en dos pasos" action="Desactivar" danger close={() => setAsking(null)}
          run={async (password) => { await disableTwoFactor(password); changed('Ya no te pedimos el código. Se cerró tu sesión en los demás dispositivos.'); }}>
          Vas a ingresar solo con la contraseña. Tus códigos de recuperación dejan de servir.
        </PasswordDialog>
      )}
    </>
  );
}

function PasswordDialog({ title, action, danger, close, run: act, children }: {
  title: string; action: string; danger?: boolean; close: () => void; run: (password: string) => Promise<void>; children: ReactNode;
}) {
  const [password, setPassword] = useState('');
  const { run, busy, error } = useAction();
  const form = useFieldFocus(error);
  return (
    <Dialog title={title} onClose={close}>
      <form ref={form} className="form" onSubmit={(e) => { e.preventDefault(); void run(() => act(password)).then((ok) => { if (ok) close(); }); }}>
        <p>{children}</p>
        <PasswordField label="Tu contraseña" value={password} onChange={setPassword} />
        <Notice>{error}</Notice>
        <div className="dialog-actions">
          <button type="button" className="secondary" onClick={close}>Cancelar</button>
          <button className={danger ? 'danger' : undefined} disabled={busy}>{busy ? 'Un momento…' : action}</button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Los códigos de recuperación se guardan ANTES de activar: si alguien cierra la pantalla a la mitad, no queda nada activo
 * y sigue ingresando como siempre. Nadie termina con el segundo paso puesto y sin sus códigos.
 */
function Setup({ email, cancel, finish }: { email: string; cancel: () => void; finish: () => void }) {
  const [step, setStep] = useState<'password' | 'app' | 'codes' | 'confirm'>('password');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [data, setData] = useState<Enrollment | null>(null);
  const { run, busy, error, setError } = useAction();
  const form = useFieldFocus(error);
  const leave = <button type="button" className="link" onClick={cancel}>Cancelar</button>;

  if (step === 'password' || !data) {
    return (
      <Step title="Primero, tu contraseña">
        <form ref={form} className="form" onSubmit={(e) => { e.preventDefault(); void run(async () => { setData(await startEnrollment(password)); setPassword(''); setStep('app'); }); }}>
          <PasswordField label="Tu contraseña" value={password} onChange={setPassword} />
          <Notice>{error}</Notice>
          <button disabled={busy}>{busy ? 'Un momento…' : 'Seguir'}</button>
          {leave}
        </form>
      </Step>
    );
  }
  if (step === 'app') {
    return (
      <Step title="1 de 3. Agregá MiClub a tu aplicación">
        <p>Abrí la aplicación de códigos, elegí agregar una cuenta y escaneá esto.</p>
        <Qr text={data.uri} label="Código QR para la aplicación de códigos" />
        <p>¿Estás en el mismo teléfono? <a href={data.uri}>Abrila desde acá</a> o copiá la clave.</p>
        <div className="offline"><dl><div><dt>Clave</dt><dd><span>{groupKey(data.key)}</span><CopyButton value={data.key} label="la clave" /></dd></div></dl></div>
        <div className="row"><button type="button" onClick={() => setStep('codes')}>Ya la agregué</button>{leave}</div>
      </Step>
    );
  }
  if (step === 'codes') {
    return (
      <Step title="2 de 3. Guardá tus códigos de recuperación">
        <p>Sirven para ingresar si perdés el teléfono. Guardalos fuera del teléfono, por ejemplo impresos.</p>
        <RecoveryCodes codes={data.codes} email={email} action="Seguir" next={() => setStep('confirm')}>{leave}</RecoveryCodes>
      </Step>
    );
  }
  return (
    <Step title="3 de 3. Escribí el código que ves ahora">
      <form ref={form} className="form" onSubmit={(e: FormEvent) => { e.preventDefault(); void run(async () => { await confirmEnrollment(code); finish(); }); }}>
        <AppCodeField value={code} onChange={(v) => { setCode(v); setError(''); }} />
        <Notice>{error}</Notice>
        <button disabled={busy}>{busy ? 'Un momento…' : 'Activar'}</button>
        <div className="row"><button type="button" className="link" onClick={() => { setError(''); setStep('app'); }}>Volver a ver el QR</button>{leave}</div>
      </form>
      <p className="muted">Al activarlo se cierra tu sesión en los demás dispositivos.</p>
    </Step>
  );
}

/** Al pasar de paso, el foco va al título: quien usa lector de pantalla se entera de que cambió. */
function Step({ title, children }: { title: string; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); window.scrollTo(0, 0); }, [title]);
  return <section className="section two-factor"><h2 ref={heading} tabIndex={-1}>{title}</h2>{children}</section>;
}

export function AppCodeField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <Field label="Código de la aplicación" hint="Son 6 números y cambian cada 30 segundos.">
      <input className="code" name="code" required inputMode="numeric" autoComplete="one-time-code" pattern="\s*\d{3}\s?\d{3}\s*" title="Son 6 números" maxLength={9} value={value} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

function RecoveryCodes({ codes, email, action, next, children }: { codes: string[]; email: string; action: string; next: () => void; children?: ReactNode }) {
  const [saved, setSaved] = useState(false);
  const text = codes.join('\n');
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); next(); }}>
      <ul className="codes" aria-label="Códigos de recuperación">{codes.map((c) => <li key={c}><code>{c}</code></li>)}</ul>
      <div className="actions">
        <CopyButton value={text} label="los códigos" />
        <button type="button" className="secondary" onClick={() => saveFile(new Blob([`Códigos de recuperación de MiClub para ${email}\nCada uno sirve una sola vez.\n\n${text}\n`], { type: 'text/plain;charset=utf-8' }), 'miclub-codigos.txt')}>Descargar</button>
      </div>
      <p>Cada uno sirve una sola vez. No los vamos a volver a mostrar.</p>
      <p><b>Si perdés el teléfono y también estos códigos, no vas a poder ingresar</b> hasta que el equipo de MiClub confirme que la cuenta es tuya.</p>
      <label className="choice"><input type="checkbox" required checked={saved} onChange={(e) => setSaved(e.target.checked)} /><span>Ya los guardé</span></label>
      <button disabled={!saved}>{action}</button>
      {children}
    </form>
  );
}
