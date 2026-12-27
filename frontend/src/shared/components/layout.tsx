import { useEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { BackIcon } from './icons';
import { Notice } from './ui';

/** Título de la pestaña del navegador. */
export function useTitle(title: string) {
  useEffect(() => {
    document.title = `${title} | MiClub`;
    return () => { document.title = 'MiClub'; };
  }, [title]);
}

/** Encabezado de pantalla: título, una línea de contexto y las acciones a la derecha. */
export function PageHeader({ title, back, actions, children }: {
  title: string; back?: { to: string; label: string }; actions?: ReactNode; children?: ReactNode;
}) {
  useTitle(title);
  return (
    <>
      {back && <Back {...back} />}
      <header className="top"><div><h1>{title}</h1>{children}</div>{actions && <div className="acts">{actions}</div>}</header>
    </>
  );
}

export const Back = ({ to, label }: { to: string; label: string }) => <Link className="back" to={to} aria-label={`Volver a ${label}`}><BackIcon size={18} />{label}</Link>;

/** Pantalla o lista sin datos: dice qué falta y qué hacer. */
export function Empty({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="empty">
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {actions && <div className="row">{actions}</div>}
    </div>
  );
}

/** Resultado de una acción. Se trae a la vista: el botón que la disparó puede estar más abajo. */
export function Done({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (children) ref.current?.scrollIntoView({ block: 'center' }); }, [children]);
  return <div ref={ref}><Notice kind="ok">{children}</Notice></div>;
}
