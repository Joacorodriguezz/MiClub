import { Link } from 'react-router-dom';
import { Confirm } from '../../shared/components/Dialog';
import { Loaded, Notice, Section, Table } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import { day } from '../../shared/utils/format';
import { useClub, useClubQuery } from '../auth/AuthContext';
import { measuredGroups, type PlayerAnthropometry, type Session, siteText } from './anthropometry';

/** Las tomas de un jugador, para comparar. Solo para quien tiene el permiso de antropometría. */
export function AnthropometrySection({ personId }: { personId: string }) {
  const { api } = useClub();
  const query = useClubQuery<PlayerAnthropometry>(`/squads/players/${personId}/anthropometry`);
  const { run, busy, error } = useAction();
  return (
    <Section title="Antropometría" actions={<Link className="tap" to={`/planteles/jugador/${personId}/antropometria`}>Cargar una toma</Link>}>
      <Notice>{error}</Notice>
      <Loaded query={query}>{({ sessions }) => sessions.length === 0 ? <p>Sin tomas.</p> : (
        <>
          <Comparison sessions={sessions} />
          <Table stack caption="Tomas" head={['Fecha', 'La tomó', 'Acciones']}>
            {sessions.map((s) => (
              <tr key={s.id}>
                <th scope="row" className="name">{day(s.measuredOn)}</th>
                <td className="under">{s.takenBy}</td>
                <td className="act"><Confirm label="Anular" title={`Anular la toma del ${day(s.measuredOn)}`} question="Deja de verse con todas sus medidas. Usalo si se cargó mal; después podés cargar la correcta." disabled={busy}
                  onConfirm={() => void run(async () => { await api(`/anthropometry/${s.id}`, { method: 'DELETE' }); query.reload(); })} /></td>
              </tr>
            ))}
          </Table>
        </>
      )}</Loaded>
    </Section>
  );
}

/** Una fila por medida y una columna por toma, de la más nueva a la más vieja. */
function Comparison({ sessions }: { sessions: Session[] }) {
  return (
    <div className="table scroll year-table" tabIndex={0} role="region" aria-label="Medidas de cada toma">
      <table>
        <thead><tr><th scope="col">Medida</th>{sessions.map((s) => <th key={s.id} scope="col" className="num">{day(s.measuredOn)}</th>)}</tr></thead>
        {measuredGroups(sessions).map((g) => (
          <tbody key={g.title}>
            <tr className="group"><th scope="rowgroup" colSpan={sessions.length + 1}>{g.title} ({g.unit})</th></tr>
            {g.sites.map((site) => (
              <tr key={site.key}><th scope="row" className="in">{site.name}</th>{sessions.map((s) => <td key={s.id} className="num">{siteText(s.values[site.key], g)}</td>)}</tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}
