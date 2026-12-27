import { useClub } from '../auth/AuthContext';
import { Loading, Notice, Table } from '../../shared/components/ui';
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
      <Table stack caption="Actividad" head={['Qué pasó', 'Quién', 'Cuándo']}>
        {rows.map((e) => (
          <tr key={e.id}>
            <td className="name full">{describe(e)}</td>
            <td className="under">{e.by ?? 'Automático'}</td>
            <td className="side nowrap">{moment(e.at)}</td>
          </tr>
        ))}
      </Table>
      <Notice>{error}</Notice>
      {hasMore && <p><button type="button" className="secondary" onClick={more}>Ver más</button></p>}
    </>
  );
}
