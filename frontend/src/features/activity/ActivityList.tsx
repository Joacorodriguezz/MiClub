import { useClub } from '../auth/AuthContext';
import { Loading, Notice } from '../../shared/components/ui';
import { usePages } from '../../shared/hooks/usePages';
import { moment } from '../../shared/utils/format';
import { describe, type AuditEntry } from './activity';

interface AuditPage { entries: AuditEntry[]; nextCursor: string | null }

/** Quién hizo qué y cuándo, de lo más nuevo a lo más viejo, de a tramos. */
export function Activity() {
  const { club, api } = useClub();
  const { rows, page, error, hasMore, more, reload } = usePages<AuditPage, AuditEntry>({
    key: `${club.id}/audit-logs`,
    load: (paging, signal) => api<AuditPage>(`/audit-logs?${paging}`, { signal }),
    items: (p) => p.entries,
    next: (p) => (p.nextCursor ? `cursor=${p.nextCursor}` : null),
  });
  if (!page) return error ? <Notice>{error} <button type="button" className="link" onClick={reload}>Reintentar</button></Notice> : <Loading />;
  if (rows.length === 0) return <p>Todavía no hay actividad.</p>;
  return (
    <>
      <ul className="rows">
        {rows.map((e) => <li key={e.id}>{describe(e)}<small className="num">{moment(e.at)}{e.by ? `, ${e.by}` : ', automático'}</small></li>)}
      </ul>
      <Notice>{error}</Notice>
      {hasMore && <p><button type="button" className="secondary" onClick={more}>Ver más</button></p>}
    </>
  );
}
