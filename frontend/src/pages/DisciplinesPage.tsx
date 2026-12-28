import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { useAccess } from '../features/permissions/AccessContext';
import { SeasonForm } from '../features/sports/forms';
import { listed, type Discipline, type Season } from '../features/sports/sports';
import { Dialog } from '../shared/components/Dialog';
import { Done, Empty, MORE, PageHeader } from '../shared/components/layout';
import { Field, Loaded, Notice, Section, Table } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import { day } from '../shared/utils/format';

export function DisciplinesPage() {
  const { can } = useAccess();
  const manage = can('pricing.manage');
  const disciplines = useClubQuery<{ disciplines: Discipline[] }>('/disciplines');
  const seasons = useClubQuery<{ seasons: Season[] }>('/seasons');
  const [adding, setAdding] = useState(false);
  const [season, setSeason] = useState<Season | 'new' | null>(null);
  const [done, setDone] = useState('');
  return (
    <>
      <PageHeader title="Disciplinas" back={MORE} actions={manage && <button type="button" onClick={() => { setDone(''); setAdding(true); }}>Agregar disciplina</button>}>
        <p>A cada socio se lo anota desde su ficha.</p>
      </PageHeader>
      <Done>{done}</Done>
      <Loaded query={disciplines}>
        {({ disciplines: list }) => list.length === 0 ? (
          <Empty title="Todavía no hay disciplinas">Si el club cobra una sola cuota para todos, no hace falta cargarlas. Si cobra aparte fútbol, vóley o patín, empezá por la que tiene más gente.</Empty>
        ) : (
          <Table stack caption="Disciplinas" head={['Disciplina', 'Ligas', { label: 'Socios', money: true }]}>
            {list.map((d) => (
              <tr key={d.id} className="row-link">
                <th scope="row" className="name"><Link className="open" to={`/disciplinas/${d.id}`}>{d.name}</Link></th>
                <td className="under">{d.leagues.length === 0 ? <span className="tag wait">Falta la liga</span> : listed(d.leagues.map((l) => l.name))}</td>
                <td className="num main">{d.activeEnrollments.toLocaleString('es-AR')}<span className="unit"> {d.activeEnrollments === 1 ? 'socio' : 'socios'}</span></td>
              </tr>
            ))}
          </Table>
        )}
      </Loaded>
      {(disciplines.data?.disciplines.length ?? 0) > 0 && (
        <Section title="Temporadas" actions={manage && <button type="button" className="link" onClick={() => { setDone(''); setSeason('new'); }}>Agregar temporada</button>}>
          <p>Las categorías por edad cambian con cada temporada.</p>
          <Loaded query={seasons}>
            {({ seasons: list }) => list.length === 0 ? <p>Todavía no hay ninguna.</p> : (
              <Table stack caption="Temporadas" head={['Temporada', 'Empieza', 'Termina', '']}>
                {list.map((s) => (
                  <tr key={s.id}>
                    <th scope="row" className="name">{s.year}</th>
                    <td className="under"><span className="unit">Del </span>{day(s.startsOn)}<span className="unit"> al {day(s.endsOn)}</span></td>
                    <td className="off-phone">{day(s.endsOn)}</td>
                    <td className="act">{manage && <button type="button" className="link" onClick={() => { setDone(''); setSeason(s); }}>Cambiar fechas<span className="sr"> de {s.year}</span></button>}</td>
                  </tr>
                ))}
              </Table>
            )}
          </Loaded>
        </Section>
      )}
      {adding && <Dialog title="Disciplina nueva" onClose={() => setAdding(false)}><NewDiscipline /></Dialog>}
      {season && (
        <Dialog title={season === 'new' ? 'Temporada nueva' : `Temporada ${season.year}`} onClose={() => setSeason(null)}>
          <SeasonForm season={season === 'new' ? null : season} seasons={seasons.data?.seasons ?? []} saved={(text) => { setSeason(null); setDone(text); seasons.reload(); }} />
        </Dialog>
      )}
    </>
  );
}

function NewDiscipline() {
  const { api } = useClub();
  const navigate = useNavigate();
  const { run, busy, error } = useAction();
  return (
    <form className="form" onSubmit={(event) => {
      event.preventDefault();
      const name = new FormData(event.currentTarget).get('name');
      void run(async () => {
        const { id } = await api<{ id: string }>('/disciplines', { method: 'POST', body: { name } });
        navigate(`/disciplinas/${id}`);
      });
    }}>
      <Field label="Nombre" hint="Por ejemplo: Fútbol, Vóley femenino, Patín."><input name="name" required maxLength={80} autoComplete="off" /></Field>
      <Notice kind="info">Desde que hay una disciplina, la cuota se emite por socio: la social y una por cada disciplina en la que esté anotado.</Notice>
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy}>Crear disciplina</button></div>
    </form>
  );
}
