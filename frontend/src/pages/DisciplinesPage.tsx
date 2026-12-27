import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { useAccess } from '../features/permissions/AccessContext';
import { SeasonForm } from '../features/sports/forms';
import { disciplineSummary, type Discipline, type Season } from '../features/sports/sports';
import { Dialog } from '../shared/components/Dialog';
import { ChevronIcon } from '../shared/components/icons';
import { Done, Empty, PageHeader } from '../shared/components/layout';
import { Field, Loaded, Notice, Section } from '../shared/components/ui';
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
      <PageHeader title="Disciplinas" back={{ to: '/club', label: 'El club' }} actions={manage && <button type="button" onClick={() => { setDone(''); setAdding(true); }}>Agregar disciplina</button>}>
        <p>Cada disciplina tiene su precio, sus ligas y sus categorías por edad. A cada socio se lo anota desde su ficha.</p>
      </PageHeader>
      <Done>{done}</Done>
      <Loaded query={disciplines}>
        {({ disciplines: list }) => list.length === 0 ? (
          <Empty title="Todavía no hay disciplinas">Si el club cobra una sola cuota para todos, no hace falta cargarlas. Si cobra aparte fútbol, vóley o patín, empezá por la que tiene más gente.</Empty>
        ) : (
          <ul className="places rows">
            {list.map((d) => <li key={d.id}><Link className="no-icon" to={`/disciplinas/${d.id}`}><span><b>{d.name}</b><small className="num">{disciplineSummary(d)}</small></span><ChevronIcon /></Link></li>)}
          </ul>
        )}
      </Loaded>
      {(disciplines.data?.disciplines.length ?? 0) > 0 && (
        <Section title="Temporadas" actions={manage && <button type="button" className="link" onClick={() => { setDone(''); setSeason('new'); }}>Agregar temporada</button>}>
          <p>Las categorías por edad cambian con cada temporada.</p>
          <Loaded query={seasons}>
            {({ seasons: list }) => list.length === 0 ? <p>Todavía no hay ninguna.</p> : (
              <ul className="rows">
                {list.map((s) => (
                  <li key={s.id} className="line">
                    <div><b className="num">{s.year}</b><small className="num">Del {day(s.startsOn)} al {day(s.endsOn)}</small></div>
                    {manage && <button type="button" className="link" onClick={() => { setDone(''); setSeason(s); }}>Cambiar fechas</button>}
                  </li>
                ))}
              </ul>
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
