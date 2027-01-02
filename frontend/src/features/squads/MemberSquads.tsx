import { useState } from 'react';
import { useClub, useClubQuery } from '../auth/AuthContext';
import { Loaded, Notice } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import { byLeague, choose, isChosen, type Squad, type SquadRef } from './squads';

/** Qué planteles ve una persona del equipo. Solo lo abre el dueño. */
export function MemberSquads({ memberId, saved }: { memberId: string; saved: () => void }) {
  const all = useClubQuery<{ squads: Squad[] }>('/squads');
  const mine = useClubQuery<{ squads: SquadRef[] }>(`/members/${memberId}/squads`);
  return (
    <Loaded query={all}>{({ squads }) => (
      <Loaded query={mine}>{({ squads: chosen }) => <Form memberId={memberId} squads={squads} initial={chosen} saved={saved} />}</Loaded>
    )}</Loaded>
  );
}

function Form({ memberId, squads, initial, saved }: { memberId: string; squads: Squad[]; initial: SquadRef[]; saved: () => void }) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  const [chosen, setChosen] = useState(initial);
  const leagues = byLeague(squads, initial);
  if (leagues.length === 0) return <p>Todavía no hay categorías por edad. Cargalas y confirmalas en Disciplinas, dentro de cada liga.</p>;
  const box = (squad: SquadRef, label: string, disabled = false) => (
    <li key={squad.category ?? ''}><label>
      <input type="checkbox" disabled={disabled} checked={disabled || isChosen(chosen, squad)} onChange={(event) => setChosen(choose(chosen, squad, event.currentTarget.checked))} />
      <span>{label}</span>
    </label></li>
  );
  return (
    <form className="form" onSubmit={(event) => {
      event.preventDefault();
      void run(async () => { await api(`/members/${memberId}/squads`, { method: 'PUT', body: { squads: chosen } }); saved(); });
    }}>
      <p>Ve a los jugadores de lo que tildes, con su posición y contacto de emergencia. No ve deudas ni pagos.</p>
      {leagues.map((l) => {
        const whole = { leagueId: l.leagueId, category: null };
        return (
          <fieldset key={l.leagueId} className="permissions" disabled={busy}>
            <legend>{l.name}</legend>
            <ul className="plain checks-list">
              {box(whole, 'Toda la liga, también quienes no tienen categoría')}
              {l.categories.map((category) => box({ leagueId: l.leagueId, category }, category, isChosen(chosen, whole)))}
            </ul>
          </fieldset>
        );
      })}
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy}>Guardar planteles</button></div>
    </form>
  );
}
