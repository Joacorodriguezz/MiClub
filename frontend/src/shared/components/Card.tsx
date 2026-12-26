import type { ReactNode } from 'react';

type CardProps = {
  /** Título visible; se usa también como nombre accesible de la sección. */
  title?: ReactNode;
  /** Nivel del título según la jerarquía de la pantalla. */
  level?: 2 | 3;
  /** Texto corto al lado del título (por ejemplo, la moneda). */
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
};

/** Contenedor de lectura con borde. Agrupa un tema; no se usa para decorar. */
export function Card({ title, level = 3, aside, children, className }: CardProps) {
  const Heading = level === 2 ? 'h2' : 'h3';
  return (
    <section className={['card', className ?? ''].filter(Boolean).join(' ')}>
      {title ? (
        <header className="card__header">
          <Heading className="card__title">{title}</Heading>
          {aside ? <span className="card__aside">{aside}</span> : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}
