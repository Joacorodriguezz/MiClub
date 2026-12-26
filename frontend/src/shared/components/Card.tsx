import { useId, type ReactNode } from 'react';

type CardProps = {
  /** Título visible; nombra la sección para lectores de pantalla (aria-labelledby). */
  title?: ReactNode;
  /** Nivel del título según la jerarquía de la pantalla. */
  level?: 2 | 3;
  children: ReactNode;
  className?: string;
};

/** Contenedor de lectura con borde. Agrupa un tema; no se usa para decorar. */
export function Card({ title, level = 3, children, className }: CardProps) {
  const titleId = useId();
  const Heading = level === 2 ? 'h2' : 'h3';
  return (
    <section
      className={['card', className ?? ''].filter(Boolean).join(' ')}
      aria-labelledby={title ? titleId : undefined}
    >
      {title ? (
        <header className="card__header">
          <Heading id={titleId} className="card__title">
            {title}
          </Heading>
        </header>
      ) : null}
      {children}
    </section>
  );
}
