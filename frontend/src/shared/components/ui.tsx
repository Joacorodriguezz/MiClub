import { useId, type ReactNode } from 'react';
import { pesos } from '../utils/format';
import { initials } from '../utils/initials';
import { AlertIcon, CheckIcon, InfoIcon } from './icons';

const NOTICE_ICONS = { bad: AlertIcon, ok: CheckIcon, info: InfoIcon };

export function Notice({ kind = 'bad', children }: { kind?: 'bad' | 'ok' | 'info'; children: ReactNode }) {
  if (!children) return null;
  const Icon = NOTICE_ICONS[kind];
  return <div className={`notice ${kind}`} role={kind === 'bad' ? 'alert' : 'status'}><Icon /><div>{children}</div></div>;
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

export function Loading({ label = 'Cargando…' }: { label?: string }) {
  return <div className="skeleton" role="status"><span className="sr">{label}</span><i /><i /><i /></div>;
}

/** Contenido de una consulta: cargando, error con reintento, o los datos. */
export function Loaded<T>({ query, children }: {
  query: { data: T | null; error: string; retryable?: boolean; loading: boolean; reload: () => void };
  children: (data: T) => ReactNode;
}) {
  return (
    <>
      {query.error && (
        <Notice>{query.error}{query.retryable !== false && <> <button type="button" className="link" onClick={query.reload}>Reintentar</button></>}</Notice>
      )}
      {query.data !== null ? children(query.data) : query.loading && <Loading />}
    </>
  );
}

/** `big` es para el importe principal de una pantalla. */
export function Money({ cents, strong, big }: { cents: number; strong?: boolean; big?: boolean }) {
  return <span className={big ? 'money big' : strong ? 'money strong' : 'money'}>{pesos(cents)}</span>;
}

type Heading = string | { label: string; money?: boolean; wideOnly?: boolean };

/**
 * Tabla con encabezado fijo. Las columnas `wideOnly` no se muestran en el celular. Con `stack`, en el celular cada fila
 * se reacomoda en dos o tres líneas: cada celda dice dónde va con su clase (`name`, `main`, `under`, `side`, `full`, `act`), y con `pick`
 * empieza con una casilla.
 */
export function Table({ caption, head, stack, pick, children }: { caption: string; head: Heading[]; stack?: boolean; pick?: boolean; children: ReactNode }) {
  return (
    <div className={stack ? 'table fit' : 'table'} {...(stack ? {} : { tabIndex: 0, role: 'region', 'aria-label': caption })}>
      <table className={stack ? (pick ? 'stack pick' : 'stack') : undefined} aria-label={stack ? caption : undefined}>
        <thead>
          <tr>
            {head.map((h, i) => {
              const { label, money, wideOnly } = typeof h === 'string' ? { label: h } as Exclude<Heading, string> : h;
              return <th key={i} scope="col" className={[money && 'num', wideOnly && 'wide-only'].filter(Boolean).join(' ') || undefined}>{label || <span className="sr">{pick && i === 0 ? 'Elegir' : 'Acciones'}</span>}</th>;
            })}
          </tr>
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

/** Escudo del club con sus iniciales. Acompaña siempre al nombre. */
function Crest({ letters }: { letters: string }) {
  return (
    <svg className="crest" viewBox="0 0 48 48" aria-hidden="true">
      <circle cx="24" cy="24" r="22.5" /><circle cx="24" cy="24" r="18.5" /><text x="24" y="31">{letters}</text>
    </svg>
  );
}

/** Sello chico: esa cuota está paga. El texto va aparte, para quien no lo ve. */
export const Seal = () => <span className="seal"><CheckIcon size={12} /></span>;

/** Sello grande, para cuando no se debe nada. La pantalla ya lo dice con palabras. */
export const Stamp = () => <span className="stamp" aria-hidden="true">Al día</span>;

/** Club actual. Con más de uno, un selector encima del nombre: así se lee entero aunque sea largo. */
export function ClubLine({ name, letters, clubs, value, onChange }: { name: string; /** Si no salen bien del nombre. */ letters?: string; clubs?: { id: string; name: string }[]; value?: string; onChange?: (id: string) => void }) {
  const many = clubs !== undefined && clubs.length > 1;
  return (
    <div className={many ? 'club-line switch' : 'club-line'}>
      <Crest letters={letters ?? initials(name)} />
      <span aria-hidden={many || undefined}>{name}</span>
      {many && (
        <select aria-label="Club" value={value} onChange={(e) => onChange?.(e.target.value)}>
          {clubs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      )}
    </div>
  );
}
