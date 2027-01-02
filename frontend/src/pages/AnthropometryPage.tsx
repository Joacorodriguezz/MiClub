import { useRef, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { readSession, SITE_GROUPS, type PlayerAnthropometry } from '../features/squads/anthropometry';
import { PageHeader } from '../shared/components/layout';
import { Field, Loaded, Notice } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import { today } from '../shared/utils/format';

/** Una toma completa de un jugador. Se guarda solo lo que se completó. */
export function AnthropometryPage() {
  const { id = '' } = useParams();
  const query = useClubQuery<PlayerAnthropometry>(`/squads/players/${id}/anthropometry`);
  const name = query.data ? `${query.data.firstName} ${query.data.lastName}` : 'Jugador';
  return (
    <>
      <PageHeader title="Antropometría" back={{ to: `/planteles/jugador/${id}`, label: name }}>
        <p>Completá las medidas que tomaste. Las anteriores quedan en la historia.</p>
      </PageHeader>
      <Loaded query={query}>{() => <SessionForm personId={id} />}</Loaded>
    </>
  );
}

function SessionForm({ personId }: { personId: string }) {
  const { api } = useClub();
  const navigate = useNavigate();
  const { run, busy, error, setError } = useAction();
  /** Uno por formulario: reintentar tras un corte no duplica la toma. */
  const requestId = useRef(crypto.randomUUID());
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const read = readSession((key) => String(form.get(key) ?? ''));
    if ('error' in read) return setError(read.error);
    void run(async () => {
      await api(`/squads/players/${personId}/anthropometry`, { method: 'POST', body: { requestId: requestId.current, measuredOn: form.get('measuredOn'), values: read.values } });
      navigate(`/planteles/jugador/${personId}`);
    });
  }
  return (
    <form className="form measures" onSubmit={submit}>
      <Field label="Fecha de la toma"><input name="measuredOn" type="date" required max={today()} defaultValue={today()} /></Field>
      {SITE_GROUPS.map((g) => (
        <fieldset key={g.title} className="lineup-row">
          <legend>{g.title} ({g.unit})</legend>
          <div className="pair">
            {g.sites.map((s) => <Field key={s.key} label={s.name}><input name={s.key} inputMode="decimal" autoComplete="off" /></Field>)}
          </div>
        </fieldset>
      ))}
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy}>Guardar toma</button></div>
    </form>
  );
}
