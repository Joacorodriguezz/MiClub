import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { useAccess } from '../features/permissions/AccessContext';
import { LineupForm, MatchForm, MinutesForm, SubstitutionForm } from '../features/squads/MatchForms';
import { canEnter, matchBody, onField, resultText, venueName, type LineupPlayer, type Match } from '../features/squads/matches';
import { NO_CATEGORY, squadPath } from '../features/squads/squads';
import { Confirm, Dialog } from '../shared/components/Dialog';
import { Done, PageHeader } from '../shared/components/layout';
import { Loaded, Notice, Section, Table } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import { day, today } from '../shared/utils/format';

/** Un partido, pensado para cargarlo desde el celular: cada cosa se guarda en el momento. */
export function MatchPage() {
  const { id = '' } = useParams();
  const query = useClubQuery<Match>(`/matches/${id}`);
  const match = query.data;
  return (
    <>
      <PageHeader title={match ? `Contra ${match.opponent}` : 'Partido'} back={match ? { to: squadPath(match), label: match.category ?? NO_CATEGORY } : { to: '/planteles', label: 'Planteles' }}>
        {match && <p>{day(match.playedOn)}, {venueName(match.venue).toLowerCase()}. {resultText(match, today())}</p>}
      </PageHeader>
      <Loaded query={query}>{(m) => <Detail match={m} changed={query.reload} />}</Loaded>
    </>
  );
}

type Open = 'header' | 'lineup' | 'substitution' | LineupPlayer | null;

function Detail({ match: m, changed }: { match: Match; changed: () => void }) {
  const { api } = useClub();
  const { can } = useAccess();
  const navigate = useNavigate();
  const edit = can('matches.edit');
  const [open, setOpen] = useState<Open>(null);
  const [done, setDone] = useState('');
  const { run, busy, error } = useAction();
  const start = (what: Open) => () => { setDone(''); setOpen(what); };
  const save = async (changes: object, text: string) => {
    await api(`/matches/${m.id}`, { method: 'PUT', body: matchBody(m, changes) });
    setOpen(null); setDone(text); changed();
  };
  const name = (personId: string) => { const p = m.players.find((x) => x.personId === personId); return p ? `${p.firstName} ${p.lastName}` : ''; };
  const full = m.maxSubstitutions !== null && m.substitutions.length >= m.maxSubstitutions;
  const canChange = !full && onField(m).size > 0 && canEnter(m).length > 0;
  return (
    <>
      <Done>{done}</Done>
      {edit && <p><button type="button" className="link" onClick={start('header')}>Cambiar rival, fecha o resultado</button></p>}
      <Section title="Quiénes van" actions={edit && <button type="button" className={m.players.length ? 'link' : undefined} onClick={start('lineup')}>{m.players.length ? 'Cambiar la lista' : 'Armar la lista'}</button>}>
        {m.players.length === 0 ? <p>Todavía no se armó la lista.</p> : (
          <Table stack caption="Quiénes van" head={['Jugador', 'Arranca', m.minutes === null ? 'Jugó' : { label: 'Minutos', money: true }, '']}>
            {m.players.map((p) => (
              <tr key={p.personId}>
                <th scope="row" className="name">{p.lastName}, {p.firstName}</th>
                <td className="under">{p.starter ? 'Titular' : 'Suplente'}{p.manualMinutes !== null && ', minutos corregidos a mano'}</td>
                <td className={m.minutes === null ? 'main' : 'num main'}>{p.playedMinutes === null ? (p.played ? 'Jugó' : 'No entró') : <>{p.playedMinutes}<span className="unit"> min</span></>}</td>
                <td className="act">{edit && m.minutes !== null && <button type="button" className="link" onClick={start(p)}>Corregir minutos<span className="sr"> de {p.firstName} {p.lastName}</span></button>}</td>
              </tr>
            ))}
          </Table>
        )}
      </Section>
      {m.players.length > 0 && (
        <Section title="Cambios" actions={edit && canChange && <button type="button" onClick={start('substitution')}>Agregar cambio</button>}>
          {m.substitutions.length === 0 ? <p>Sin cambios.</p> : (
            <ol className="plain rows changes">
              {m.substitutions.map((s, i) => (
                <li key={i}>
                  <span>{s.minute !== null && <b>Minuto {s.minute}. </b>}Entró {name(s.inPersonId)} por {name(s.outPersonId)}</span>
                  {edit && <button type="button" className="link" disabled={busy} onClick={() => { setDone(''); void run(() => save({ substitutions: m.substitutions.filter((_, x) => x !== i) }, 'Cambio quitado.')); }}>Quitar<span className="sr"> el cambio de {name(s.outPersonId)} por {name(s.inPersonId)}</span></button>}
                </li>
              ))}
            </ol>
          )}
          {edit && full && <p>Ya se hicieron todos los cambios permitidos.</p>}
        </Section>
      )}
      <Notice>{error}</Notice>
      {edit && (
        <div className="more-actions section">
          <Confirm label="Anular el partido" title={`Anular el partido contra ${m.opponent}`} question="Deja de verse y sus minutos no se suman. Usalo si se cargó por error." disabled={busy}
            onConfirm={() => void run(async () => { await api(`/matches/${m.id}`, { method: 'DELETE' }); navigate(squadPath(m), { replace: true }); })} />
        </div>
      )}
      {open === 'header' && <Dialog title="Datos del partido" onClose={() => setOpen(null)}><MatchForm match={m} rules={m} label="Guardar partido" save={(h) => save(h, 'Partido guardado.')} /></Dialog>}
      {open === 'lineup' && <Dialog title="Quiénes van" onClose={() => setOpen(null)}><LineupForm match={m} save={(players) => save({ players }, 'Lista guardada.')} /></Dialog>}
      {open === 'substitution' && <Dialog title="Agregar cambio" onClose={() => setOpen(null)}><SubstitutionForm match={m} save={(substitutions) => save({ substitutions }, 'Cambio guardado.')} /></Dialog>}
      {open !== null && typeof open === 'object' && m.minutes !== null && (
        <Dialog title={`Minutos de ${open.firstName} ${open.lastName}`} onClose={() => setOpen(null)}>
          <MinutesForm player={open} max={m.minutes} save={(manualMinutes) => save({ players: m.players.map((p) => (p.personId === open.personId ? { ...p, manualMinutes } : p)) }, 'Minutos guardados.')} />
        </Dialog>
      )}
    </>
  );
}
