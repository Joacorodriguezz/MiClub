import { useId, type InputHTMLAttributes } from 'react';

type FieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> & {
  label: string;
  /** Ayuda corta debajo del campo. Se asocia con aria-describedby. */
  hint?: string;
  /** Id de un aviso externo (Notice) que describe el error del campo. */
  errorId?: string;
};

/** Campo de texto con etiqueta asociada (htmlFor/id) y descripción accesible. */
export function Field({ label, hint, errorId, className, ...input }: FieldProps) {
  const id = useId();
  const hintId = hint ? `${id}-ayuda` : undefined;
  const describedBy = [input['aria-describedby'], hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={['field', className ?? ''].filter(Boolean).join(' ')}>
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <input
        {...input}
        id={id}
        className="field__input"
        aria-describedby={describedBy}
        aria-invalid={errorId ? true : input['aria-invalid']}
      />
      {hint ? (
        <p id={hintId} className="field__hint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
