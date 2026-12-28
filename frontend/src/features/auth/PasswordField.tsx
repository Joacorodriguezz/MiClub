import { useId, useState } from 'react';

/** Contraseña con un botón para ver lo escrito: en el celular es fácil errarle a una tecla. */
export function PasswordField({ label, hint, value, onChange, isNew }: {
  label: string; hint?: string; value: string; onChange: (value: string) => void; /** Se está eligiendo, no recordando. */ isNew?: boolean;
}) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="password">
        <input id={id} type={visible ? 'text' : 'password'} name="password" required autoComplete={isNew ? 'new-password' : 'current-password'} autoCapitalize="none" spellCheck={false}
          minLength={isNew ? 10 : undefined} maxLength={isNew ? 128 : undefined} aria-describedby={hint ? `${id}-hint` : undefined} value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="link" aria-label={visible ? 'Ocultar lo escrito' : 'Mostrar lo escrito'} onClick={() => setVisible(!visible)}>{visible ? 'Ocultar' : 'Mostrar'}</button>
      </div>
      {hint && <small id={`${id}-hint`}>{hint}</small>}
    </div>
  );
}
