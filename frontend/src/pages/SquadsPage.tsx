import { useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { useAccess } from '../features/permissions/AccessContext';
import { AnthropometrySection } from '../features/squads/AnthropometrySection';
import { MatchForm } from '../features/squads/MatchForms';
import { matchPath, resultText, venueName, type PlayerMatches, type SquadMatches } from '../features/squads/matches';
import { heightText, weightText, type Measurement } from '../features/squads/measurements';
import { ageOn, measurementsPath, NO_CATEGORY, squadPath, type Player, type Squad } from '../features/squads/squads';
import { Confirm, Dialog } from '../shared/components/Dialog';
import { Empty, MORE, PageHeader } from '../shared/components/layout';
import { Field, Loaded, Notice, Section, Table } from '../shared/components/ui';
import { useAction, useKept } from '../shared/hooks/useQuery';
import { day, plural, today } from '../shared/utils/format';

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

const NO_RULES = { minutes: null, starters: null, maxSubstitutions: null, reentry: false };

/** El año que se mira. Solo aparece si hay más de uno con partidos. */
function YearPicker({ years, year, onChange }: { years: number[]; year: number; onChange: (year: number) => void }) {
  if (years.length < 2) return null;
  return <Field label="Año"><select value={year} onChange={(e) => onChange(Number(e.target.value))}>{years.map((y) => <option key={y}>{y}</option>)}</select></Field>;
}

export function SquadPage() {
  const { leagueId = '' } = useParams();
  const category = useSearchParams()[0].get('categoria');
  const filter = `leagueId=${encodeURIComponent(leagueId)}${category ? `&category=${encodeURIComponent(category)}` : ''}`;
  const [year, setYear] = useState<number | null>(null);
  const query = useClubQuery<{ players: Player[] }>(`/squads/players?${filter}`);
  const matches = useKept(useClubQuery<SquadMatches>(`/squads/matches?${filter}${year ? `&year=${year}` : ''}`));
  const { api } = useClub();
  const { can } = useAccess();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  /** Uno por formulario abierto: reintentar tras un corte no crea otro partido. */
  const requestId = useRef('');
  const totals = new Map(matches.data?.totals.map((t) => [t.personId, t]));
  const timed = matches.data?.totals.some((t) => t.minutes > 0) ?? false;
  const time = (id: string) => {
    const t = totals.get(id);
    return t ? `${plural(t.matches, 'partido', 'partidos')}${timed ? `, ${t.minutes.toLocaleString('es-AR')} min` : ''}` : 'Sin partidos';
  };
  return (
    <>
      <PageHeader title={category ?? NO_CATEGORY} back={BACK} actions={can('matches.edit') && query.data && <button type="button" onClick={() => { requestId.current = crypto.randomUUID(); setAdding(true); }}>Cargar partido</button>}>
        {query.data && <p>{plural(query.data.players.length, 'jugador', 'jugadores')}</p>}
      </PageHeader>
      <Loaded query={query}>
        {({ players }) => (
          <>
            <Section title="Partidos">
              <Loaded query={matches}>{(data) => (
                <>
                  <YearPicker years={data.years} year={data.year} onChange={setYear} />
                  {data.matches.length === 0 ? <p>Todavía no hay partidos cargados en {data.year}.</p> : (
                    <Table stack caption="Partidos" head={['Rival', 'Fecha', 'Resultado']}>
                      {data.matches.map((m) => (
                        <tr key={m.id} className="row-link">
                          <th scope="row" className="name"><Link className="open" to={matchPath(m.id)}>{m.opponent}</Link></th>
                          <td className="under">{day(m.playedOn)}, {venueName(m.venue).toLowerCase()}</td>
                          <td className="main">{resultText(m, today())}</td>
                        </tr>
                      ))}
                    </Table>
                  )}
                </>
              )}</Loaded>
            </Section>
            <Section title="Jugadores" actions={can('measurements.manage') && players.length > 0 && <Link className="tap" to={measurementsPath({ leagueId, category })}>Cargar mediciones</Link>}>
              {players.length === 0 ? <p>No hay jugadores en esta categoría. Aparecen cuando el club los anota en la disciplina.</p> : (
                <Table stack caption="Jugadores" head={['Jugador', 'Posición', { label: 'Edad', money: true }, `Jugó en ${matches.data?.year ?? ''}`, 'Contacto de emergencia']}>
                  {players.map((p) => (
                    <tr key={p.id}>
                      <th scope="row" className="name"><Link to={`/planteles/jugador/${p.id}`}>{p.lastName}, {p.firstName}</Link></th>
                      <td className="under">{p.position ?? 'Sin posición'}</td>
                      <td className="num main">{p.birthDate ? ageOn(p.birthDate, today()) : ''}<span className="unit">{p.birthDate ? ' años' : 'Sin fecha de nacimiento'}</span></td>
                      <td className="under full">{matches.data && time(p.id)}</td>
                      <td className="under full"><Emergency player={p} /></td>
                    </tr>
                  ))}
                </Table>
              )}
            </Section>
          </>
        )}
      </Loaded>
      {adding && (
        <Dialog title="Cargar partido" onClose={() => setAdding(false)}>
          <MatchForm rules={matches.data?.rules ?? NO_RULES} label="Crear partido" save={async (match) => {
            const { id } = await api<{ id: string }>('/squads/matches', { method: 'POST', body: { leagueId, category, requestId: requestId.current, ...match } });
            navigate(matchPath(id));
          }} />
        </Dialog>
      )}
    </>
  );
}

/** Partidos y minutos de un jugador. Solo los de planteles que puede ver quien mira. */
export function PlayerPage() {
  const { id = '' } = useParams();
  const [year, setYear] = useState<number | null>(null);
  const query = useKept(useClubQuery<PlayerMatches>(`/squads/players/${id}/matches${year ? `?year=${year}` : ''}`));
  const { can } = useAccess();
  const played = query.data?.matches.filter((m) => m.played) ?? [];
  const minutes = played.reduce((sum, m) => sum + (m.playedMinutes ?? 0), 0);
  return (
    <>
      <PageHeader title={query.data ? `${query.data.firstName} ${query.data.lastName}` : 'Jugador'} back={BACK}>
        {query.data && <p>{query.data.year}: {plural(played.length, 'partido jugado', 'partidos jugados')}{minutes > 0 && `, ${minutes.toLocaleString('es-AR')} minutos`}</p>}
      </PageHeader>
      <Loaded query={query}>
        {(data) => (
          <>
            <YearPicker years={data.years} year={data.year} onChange={setYear} />
            {data.matches.length === 0 ? <Empty title={`Sin partidos en ${data.year}`}>Aparecen cuando está en la lista de un partido.</Empty> : (
              <Table stack caption="Partidos" head={['Rival', 'Fecha', 'Resultado', 'Jugó']}>
                {data.matches.map((m) => (
                  <tr key={m.id} className="row-link">
                    <th scope="row" className="name"><Link className="open" to={matchPath(m.id)}>{m.opponent}</Link></th>
                    <td className="under">{day(m.playedOn)}, {m.disciplineName} {m.category ?? ''}</td>
                    <td className="under full">{resultText(m, today())}</td>
                    <td className="main">{!m.played ? 'No entró' : m.playedMinutes === null ? 'Jugó' : `${m.playedMinutes} min`}</td>
                  </tr>
                ))}
              </Table>
            )}
          </>
        )}
      </Loaded>
      {query.data && can('measurements.manage') && <Measurements personId={id} />}
      {query.data && can('anthropometry.manage') && <AnthropometrySection personId={id} />}
    </>
  );
}

/** La evolución de un jugador. Solo para quien tiene el permiso de mediciones. */
function Measurements({ personId }: { personId: string }) {
  const { api } = useClub();
  const query = useClubQuery<{ measurements: Measurement[] }>(`/squads/players/${personId}/measurements`);
  const { run, busy, error } = useAction();
  return (
    <Section title="Mediciones">
      <Notice>{error}</Notice>
      <Loaded query={query}>{({ measurements }) => measurements.length === 0 ? <p>Sin mediciones.</p> : (
        <Table stack caption="Mediciones" head={['Fecha', 'Estatura y peso', 'La tomó', '']}>
          {measurements.map((m) => (
            <tr key={m.id}>
              <th scope="row" className="name">{day(m.measuredOn)}</th>
              <td className="main">{[heightText(m.heightMm), weightText(m.weightG)].filter(Boolean).join(', ')}</td>
              <td className="under">{m.takenBy}</td>
              <td className="act"><Confirm label="Anular" title={`Anular la medición del ${day(m.measuredOn)}`} question="Deja de verse. Usalo si se cargó mal; después podés cargar la correcta." disabled={busy}
                onConfirm={() => void run(async () => { await api(`/measurements/${m.id}`, { method: 'DELETE' }); query.reload(); })} /></td>
            </tr>
          ))}
        </Table>
      )}</Loaded>
    </Section>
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
