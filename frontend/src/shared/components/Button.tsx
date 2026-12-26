import type { ButtonHTMLAttributes } from 'react';

type Variant = 'primary' | 'secondary';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /** primary: la acción que avanza el flujo (una por pantalla). secondary: salir, volver, reintentar. */
  variant?: Variant;
  /** Ocupa todo el ancho del contenedor (formularios en celular). */
  block?: boolean;
};

export function Button({ variant = 'primary', block = false, className, type = 'button', ...rest }: ButtonProps) {
  const classes = ['btn', `btn--${variant}`, block ? 'btn--block' : '', className ?? ''].filter(Boolean).join(' ');
  return <button type={type} className={classes} {...rest} />;
}
