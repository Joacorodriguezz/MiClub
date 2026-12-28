import { useEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { BackIcon } from './icons';
import { Notice } from './ui';

/** Encabezado de pantalla. También pone el título de la pestaña. */
export function PageHeader({ title, back, actions, children }: {
  title: string; back?: { to: string; label: string }; actions?: ReactNode; children?: ReactNode;
}) {
  useEffect(() => {
    document.title = `${title} | MiClub`;
    return () => { document.title = 'MiClub'; };
  }, [title]);
  return (
    <header className="head">
      <div>
        {back && <Link className="back" to={back.to}><BackIcon size={18} />{back.label}</Link>}
        <h1>{title}</h1>
        {children}
      </div>
      {actions && <div className="row">{actions}</div>}
    </header>
  );
}

/** Pantalla o lista sin datos: dice qué falta y qué hacer. */
export function Empty({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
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
