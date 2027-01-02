import { useRef, useState, type FormEvent } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { latestText, parseHeight, parseMeasure, type LatestMeasurement } from '../features/squads/measurements';
import { NO_CATEGORY, squadPath } from '../features/squads/squads';
import { Done, Empty, PageHeader } from '../shared/components/layout';
import { Field, Loaded, Notice } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import { day, plural, today } from '../shared/utils/format';

/** Estatura y peso de toda la categoría en una sola pantalla. Se guarda solo lo que se completó. */
export function MeasurementsPage() {
  const { leagueId = '' } = useParams();
  const category = useSearchParams()[0].get('categoria');
  const query = useClubQuery<{ players: LatestMeasurement[] }>(`/squads/measurements?leagueId=${encodeURIComponent(leagueId)}${category ? `&category=${encodeURIComponent(category)}` : ''}`);
  const [saved, setSaved] = useState({ count: 0, text: '' });
  return (
    <>
      <PageHeader title="Mediciones" back={{ to: squadPath({ leagueId, category }), label: category ?? NO_CATEGORY }}>
        <p>Completá solo a quienes midas hoy. Lo anterior queda en la historia de cada jugador.</p>
      </PageHeader>
      <Done>{saved.text}</Done>
      <Loaded query={query}>
        {({ players }) => players.length === 0 ? <Empty title="No hay jugadores en esta categoría">Aparecen cuando el club los anota en la disciplina.</Empty>
          : <Batch key={saved.count} players={players} squad={{ leagueId, category }} saved={(n) => { setSaved((s) => ({ count: s.count + 1, text: `Se ${n === 1 ? 'guardó' : 'guardaron'} ${plural(n, 'medición', 'mediciones')}.` })); query.reload(); }} />}
      </Loaded>
    </>
  );
}

function Batch({ players, squad, saved }: { players: LatestMeasurement[]; squad: { leagueId: string; category: string | null }; saved: (count: number) => void }) {
  const { api } = useClub();
  const { run, busy, error, setError } = useAction();
  /** Uno por carga: reintentar tras un corte no duplica las mediciones. Al guardar, el formulario se arma de nuevo. */
  const requestId = useRef(crypto.randomUUID());
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const rows = players.map((p) => ({ player: p, personId: p.id, heightMm: parseHeight(String(form.get(`height-${p.id}`))), weightG: parseMeasure(String(form.get(`weight-${p.id}`)), 1000) }))
      .filter((r) => r.heightMm !== null || r.weightG !== null);
    if (rows.length === 0) return setError('Completá al menos una estatura o un peso.');
    const wrong = rows.find((r) => Number.isNaN(r.heightMm) || Number.isNaN(r.weightG) || (r.heightMm !== null && (r.heightMm < 500 || r.heightMm > 2500)) || (r.weightG !== null && (r.weightG < 5000 || r.weightG > 300000)));
    if (wrong) return setError(`Revisá los números de ${wrong.player.firstName} ${wrong.player.lastName}: la estatura va en centímetros y el peso en kilos.`);
    void run(async () => {
      await api('/squads/measurements', { method: 'POST', body: { ...squad, requestId: requestId.current, measuredOn: form.get('measuredOn'), rows: rows.map(({ personId, heightMm, weightG }) => ({ personId, heightMm, weightG })) } });
      saved(rows.length);
    });
  }
  return (
    <form className="form measures" onSubmit={submit}>
      <Field label="Fecha de la medición"><input name="measuredOn" type="date" required max={today()} defaultValue={today()} /></Field>
      {players.map((p) => (
        <fieldset key={p.id} className="lineup-row">
          <legend>{p.lastName}, {p.firstName}</legend>
          <small>{latestText(p, day)}</small>
          <div className="pair">
            <Field label="Estatura (cm)"><input name={`height-${p.id}`} inputMode="decimal" autoComplete="off" /></Field>
            <Field label="Peso (kg)"><input name={`weight-${p.id}`} inputMode="decimal" autoComplete="off" /></Field>
          </div>
        </fieldset>
      ))}
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy}>Guardar mediciones</button></div>
    </form>
  );
}
