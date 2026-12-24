import { useId, type ReactNode } from 'react';
import { pesos } from '../utils/format';

export function Notice({ kind = 'bad', children }: { kind?: 'bad' | 'ok' | 'info'; children: ReactNode }) {
  if (!children) return null;
  return <p className={`notice ${kind}`} role={kind === 'bad' ? 'alert' : 'status'}>{children}</p>;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

/** Contenido de una consulta: cargando, error con reintento, o los datos. */
export function Loaded<T>({ query, children }: {
  query: { data: T | null; error: string; loading: boolean; reload: () => void };
  children: (data: T) => ReactNode;
}) {
  return (
    <>
      {query.error && (
        <div className="notice bad" role="alert">
          {query.error} <button type="button" className="link" onClick={query.reload}>Reintentar</button>
        </div>
      )}
      {query.data !== null ? children(query.data) : query.loading && <p className="muted" role="status">Cargando…</p>}
    </>
  );
}

export function Money({ cents, strong }: { cents: number; strong?: boolean }) {
  return <span className={strong ? 'money strong' : 'money'}>{pesos(cents)}</span>;
}

/** Tabla con desplazamiento propio en pantallas chicas. */
export function Table({ caption, head, children }: { caption: string; head: (string | { label: string; money: true })[]; children: ReactNode }) {
  return (
    <div className="table" tabIndex={0} role="region" aria-label={caption}>
      <table>
        <thead>
          <tr>{head.map((h, i) => typeof h === 'string' ? <th key={i} scope="col">{h || <span className="sr">Acciones</span>}</th> : <th key={i} scope="col" className="num">{h.label}</th>)}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function Section({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="section">
      <header><h2 id={id}>{title}</h2>{actions}</header>
      {children}
    </section>
  );
}
