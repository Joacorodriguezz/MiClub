import { useId, type ReactNode } from 'react';
import { initials, pesos, shortMonth } from '../utils/format';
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

/** `big` es para el importe principal de una pantalla: los centavos van más chicos. */
export function Money({ cents, strong, big }: { cents: number; strong?: boolean; big?: boolean }) {
  const text = pesos(cents);
  if (big) return <span className="money big">{text.slice(0, -3)}<span className="cents">{text.slice(-3)}</span></span>;
  return <span className={strong ? 'money strong' : 'money'}>{text}</span>;
}

type Heading = string | { label: string; money?: boolean; wideOnly?: boolean };

/** Tabla con desplazamiento propio. Las columnas `wideOnly` no se muestran en el celular. */
export function Table({ caption, head, clickable, children }: { caption: string; head: Heading[]; clickable?: boolean; children: ReactNode }) {
  return (
    <div className={clickable ? 'table clickable' : 'table'} tabIndex={0} role="region" aria-label={caption}>
      <table>
        <thead>
          <tr>
            {head.map((h, i) => {
              const { label, money, wideOnly } = typeof h === 'string' ? { label: h } as Exclude<Heading, string> : h;
              return <th key={i} scope="col" className={[money && 'num', wideOnly && 'wide-only'].filter(Boolean).join(' ') || undefined}>{label}</th>;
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

export type Tone = 'ok' | 'bad' | 'wait' | 'solid' | 'plain';

/** Talón de un cupón: el mes y el año a los que corresponde. */
export function Stub({ year, month, tone = 'plain' }: { year: number; month: number; tone?: Tone }) {
  return <span className={`stub ${tone}`}><b>{shortMonth(month)}</b><span>{year}</span></span>;
}

/** Escudo con las iniciales del club. Decorativo: el nombre siempre va al lado. */
export function Crest({ name, size = 44 }: { name: string; size?: number }) {
  return (
    <svg className="crest" width={size} height={(size * 46) / 40} viewBox="0 0 40 46" aria-hidden="true">
      <path style={{ fill: 'var(--sobre)' }} d="M2 2h36v22c0 11-7.5 17-18 21C9.5 41 2 35 2 24z" />
      <path style={{ fill: 'var(--banderin)' }} d="M2 2h36v8H2z" />
      <text x="20" y="28" textAnchor="middle" style={{ fill: 'var(--cancha)' }}>{initials(name)}</text>
    </svg>
  );
}
