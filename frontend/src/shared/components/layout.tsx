import { useEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { BackIcon } from './icons';
import { ClubLine, Notice, Stamp } from './ui';

/** Título de la pestaña del navegador. */
export function useTitle(title: string) {
  useEffect(() => {
    document.title = `${title} | MiClub`;
    return () => { document.title = 'MiClub'; };
  }, [title]);
}

/** De qué club es la pantalla. Solo en el celular: en la computadora lo dice el menú. */
export const ClubBar = ({ name }: { name: string }) => <div className="club-bar"><ClubLine name={name} /></div>;

/** Encabezado de pantalla: título, una línea de contexto y las acciones a la derecha. */
export function PageHeader({ title, back, actions, children }: {
  title: string; back?: BackTo; actions?: ReactNode; children?: ReactNode;
}) {
  useTitle(title);
  return (
    <>
      {back && <Back {...back} />}
      <header className="top"><div><h1>{title}</h1>{children}</div>{actions && <div className="acts">{actions}</div>}</header>
    </>
  );
}

interface BackTo { to: string; label: string; phoneOnly?: boolean }

/** Pantallas que en la computadora están en el menú: volver solo hace falta en el celular. */
export const MORE: BackTo = { to: '/club', label: 'Más', phoneOnly: true };
export const SETTINGS: BackTo = { to: '/club', label: 'Configuración' };

export const Back = ({ to, label, phoneOnly }: BackTo) => <Link className={phoneOnly ? 'back narrow-only' : 'back'} to={to} aria-label={`Volver a ${label}`}><BackIcon size={18} />{label}</Link>;

/** Pantalla o lista sin datos: dice qué falta y qué hacer. Con `settled`, está vacía porque nadie debe: lleva el sello. */
export function Empty({ title, settled, children, actions }: { title: string; settled?: boolean; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className={settled ? 'empty stamped' : 'empty'}>
      <div>
        <h2>{title}</h2>
        {children && <p>{children}</p>}
        {actions && <div className="row">{actions}</div>}
      </div>
      {settled && <Stamp />}
    </div>
  );
}

/** Resultado de una acción. Se trae a la vista: el botón que la disparó puede estar más abajo. */
export function Done({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (children) ref.current?.scrollIntoView({ block: 'center' }); }, [children]);
  return <div ref={ref}><Notice kind="ok">{children}</Notice></div>;
}
