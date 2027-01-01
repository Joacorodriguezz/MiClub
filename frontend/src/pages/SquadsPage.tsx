import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useClubQuery } from '../features/auth/AuthContext';
import { useAccess } from '../features/permissions/AccessContext';
import { ageOn, NO_CATEGORY, squadPath, type Player, type Squad } from '../features/squads/squads';
import { Empty, MORE, PageHeader } from '../shared/components/layout';
import { Loaded, Table } from '../shared/components/ui';
import { plural, today } from '../shared/utils/format';

/** Los planteles de quien entra: un DT ve los suyos y el dueño, todos. */
export function SquadsPage() {
  const query = useClubQuery<{ squads: Squad[] }>('/squads');
  const { role, can } = useAccess();
  return (
    <>
      <PageHeader title="Planteles" back={can('finance.view') ? MORE : undefined}><p>Los jugadores de cada categoría, según la edad y la liga.</p></PageHeader>
      <Loaded query={query}>
        {({ squads }) => squads.length === 0 ? (
          role === 'OWNER'
            ? <Empty title="Todavía no hay categorías por edad">Cargalas y confirmalas en Disciplinas, dentro de cada liga.</Empty>
            : <Empty title="Todavía no tenés planteles">Pedile al dueño del club que te asigne tus categorías.</Empty>
        ) : (
          <Table stack caption="Planteles" head={['Categoría', 'Liga', { label: 'Jugadores', money: true }]}>
            {squads.map((s) => (
              <tr key={`${s.leagueId}${s.category}`} className="row-link">
                <th scope="row" className="name"><Link className="open" to={squadPath(s)}>{s.category ?? NO_CATEGORY}</Link></th>
                <td className="under">{s.disciplineName}, {s.leagueName}</td>
                <td className="num main">{s.players.toLocaleString('es-AR')}<span className="unit"> {s.players === 1 ? 'jugador' : 'jugadores'}</span></td>
              </tr>
            ))}
          </Table>
        )}
      </Loaded>
    </>
  );
}

const BACK = { to: '/planteles', label: 'Planteles' };

export function SquadPage() {
  const { leagueId = '' } = useParams();
  const category = useSearchParams()[0].get('categoria');
  const query = useClubQuery<{ players: Player[] }>(`/squads/players?leagueId=${encodeURIComponent(leagueId)}${category ? `&category=${encodeURIComponent(category)}` : ''}`);
  return (
    <>
      <PageHeader title={category ?? NO_CATEGORY} back={BACK}>{query.data && <p>{plural(query.data.players.length, 'jugador', 'jugadores')}</p>}</PageHeader>
      <Loaded query={query}>
        {({ players }) => players.length === 0 ? (
          <Empty title="No hay jugadores en esta categoría">Aparecen cuando el club los anota en la disciplina.</Empty>
        ) : (
          <Table stack caption="Jugadores" head={['Jugador', 'Posición', { label: 'Edad', money: true }, 'Contacto de emergencia']}>
            {players.map((p) => (
              <tr key={p.id}>
                <th scope="row" className="name">{p.lastName}, {p.firstName}</th>
                <td className="under">{p.position ?? 'Sin posición'}</td>
                <td className="num main">{p.birthDate ? ageOn(p.birthDate, today()) : ''}<span className="unit">{p.birthDate ? ' años' : 'Sin fecha de nacimiento'}</span></td>
                <td className="under full"><Emergency player={p} /></td>
              </tr>
            ))}
          </Table>
        )}
      </Loaded>
    </>
  );
}

function Emergency({ player: p }: { player: Player }) {
  if (!p.emergencyName && !p.emergencyPhone) return <>Sin contacto de emergencia</>;
  return (
    <>
      {p.emergencyName}{p.emergencyRelation && ` (${p.emergencyRelation})`}{' '}
      {p.emergencyPhone && <a className="tap" href={`tel:${p.emergencyPhone.replace(/[^\d+]/g, '')}`}><span className="sr">Llamar por {p.firstName} {p.lastName}: </span>{p.emergencyPhone}</a>}
    </>
  );
}
