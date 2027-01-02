import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { useAccess } from '../features/permissions/AccessContext';
import { AgeCategoryForm, DisciplinePriceForm, NameForm, SeasonForm } from '../features/sports/forms';
import { currentSeason, listed, missingYears, monthsText, type AgeCategory, type AgeTable, type Discipline, type DisciplinePrice, type League, type Season, type SeasonWarnings } from '../features/sports/sports';
import { RulesFields, readRules } from '../features/squads/MatchForms';
import { rulesText, type MatchRules } from '../features/squads/matches';
import { Confirm, Dialog } from '../shared/components/Dialog';
import { Done, PageHeader } from '../shared/components/layout';
import { Field, Loaded, Money, Notice, Section, Table } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import { capital, day, plural, today } from '../shared/utils/format';

const BACK = { to: '/disciplinas', label: 'Disciplinas' };

export function DisciplinePage() {
  const { id = '' } = useParams();
  const query = useClubQuery<{ disciplines: Discipline[] }>('/disciplines');
  const discipline = query.data?.disciplines.find((d) => d.id === id);
  return (
    <>
      <PageHeader title={discipline?.name ?? 'Disciplina'} back={BACK} />
      <Loaded query={query}>{() => discipline ? <Detail key={id} discipline={discipline} changed={query.reload} /> : <p>Esta disciplina no existe o se dio de baja.</p>}</Loaded>
    </>
  );
}

function Detail({ discipline: d, changed }: { discipline: Discipline; changed: () => void }) {
  const { api } = useClub();
  const { can } = useAccess();
  const navigate = useNavigate();
  const manage = can('pricing.manage');
  const [naming, setNaming] = useState(false);
  const [done, setDone] = useState('');
  const { run, busy, error } = useAction();
  return (
    <>
      <p>{d.activeEnrollments === 0 ? 'Todavía no hay nadie anotado.' : `${plural(d.activeEnrollments, 'socio anotado', 'socios anotados')}.`} Para anotar a alguien, abrí su ficha en «Socios».</p>
      <Done>{done}</Done>
      {can(['finance.view', 'pricing.manage']) && <Prices disciplineId={d.id} manage={manage} />}
      <Categories discipline={d} manage={manage} changed={changed} />
      {manage && <MatchRulesSection disciplineId={d.id} />}
      {manage && (
        <div className="more-actions section">
          <button type="button" className="link" onClick={() => { setDone(''); setNaming(true); }}>Cambiar el nombre de la disciplina</button>
          {d.activeEnrollments === 0 && <Confirm label="Dar de baja la disciplina" title={`Dar de baja ${d.name}`} question="Deja de ofrecerse y no se cobra más. Lo que ya se cobró queda." disabled={busy}
            onConfirm={() => void run(async () => { await api(`/disciplines/${d.id}`, { method: 'PATCH', body: { active: false } }); navigate('/disciplinas'); })} />}
        </div>
      )}
      <Notice>{error}</Notice>
      {naming && (
        <Dialog title={`Cambiar el nombre de ${d.name}`} onClose={() => setNaming(false)}>
          <NameForm path={`/disciplines/${d.id}`} method="PATCH" label="Guardar nombre" name={d.name} saved={() => { setNaming(false); setDone('Nombre guardado.'); changed(); }} />
        </Dialog>
      )}
    </>
  );
}

/** Con esto arranca cada partido nuevo; en cada partido se puede cambiar. */
function MatchRulesSection({ disciplineId }: { disciplineId: string }) {
  const { api } = useClub();
  const query = useClubQuery<MatchRules>(`/disciplines/${disciplineId}/match-rules`);
  const { run, busy, error } = useAction();
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState('');
  return (
    <Section title="Partidos" actions={query.data && <button type="button" className="link" onClick={() => { setDone(''); setOpen(true); }}>Cambiar cómo se juega</button>}>
      <Done>{done}</Done>
      <Loaded query={query}>{(r) => (
        <>
          <p>{rulesText(r)}</p>
          {open && (
            <Dialog title="Cómo se juega" onClose={() => setOpen(false)}>
              <form className="form" onSubmit={(event) => {
                event.preventDefault();
                const body = readRules(new FormData(event.currentTarget));
                void run(async () => {
                  await api(`/disciplines/${disciplineId}/match-rules`, { method: 'PUT', body });
                  setOpen(false); setDone('Guardado. Vale para los partidos que se carguen desde ahora.'); query.reload();
                });
              }}>
                <RulesFields rules={r} />
                <Notice>{error}</Notice>
                <div className="dialog-actions"><button disabled={busy}>Guardar</button></div>
              </form>
            </Dialog>
          )}
        </>
      )}</Loaded>
    </Section>
  );
}

function Prices({ disciplineId, manage }: { disciplineId: string; manage: boolean }) {
  const query = useClubQuery<{ categories: DisciplinePrice[] }>(`/disciplines/${disciplineId}/prices`);
  const [open, setOpen] = useState<DisciplinePrice | 'all' | null>(null);
  const [done, setDone] = useState('');
  const start = (what: typeof open) => () => { setDone(''); setOpen(what); };
  const only = open === 'all' ? null : open;
  return (
    <Section title="Precio por mes" actions={manage && (query.data?.categories.length ?? 0) > 1 && <button type="button" className="link" onClick={start('all')}>Poner uno para varios</button>}>
      <Done>{done}</Done>
      <Loaded query={query}>
        {({ categories }) => categories.length === 0 ? (
          <p>El precio va por tipo de socio y todavía no hay ninguno. <Link to="/categorias">Crear los tipos de socio</Link></p>
        ) : (
          <>
            <Table stack caption="Precio por mes" head={['Tipo de socio', 'Se cobra', { label: 'Precio por mes', money: true }, '']}>
              {categories.map((c) => (
                <tr key={c.categoryId}>
                  <th scope="row" className="name">{c.categoryName}</th>
                  <td className="under">{(c.currentPriceCents ?? 0) > 0 && capital(monthsText(c.currentMonths))}</td>
                  <td className="num main">{c.currentPriceCents === null ? <span className="tag wait">Falta el precio</span> : c.currentPriceCents === 0 ? 'No paga' : <Money cents={c.currentPriceCents} strong />}</td>
                  <td className="act beside"><button type="button" className="link" onClick={start(c)}>{!manage ? 'Ver historial' : c.currentPriceCents === null ? 'Poner precio' : 'Cambiar'}<span className="sr"> de {c.categoryName}</span></button></td>
                </tr>
              ))}
            </Table>
            {open && (
              <Dialog title={only ? `Precio para ${only.categoryName}` : 'Precio de la disciplina'} onClose={() => setOpen(null)}>
                {manage && <DisciplinePriceForm disciplineId={disciplineId} prices={categories} only={only} saved={(text) => { setOpen(null); setDone(text); query.reload(); }} />}
                {only && only.prices.length > 0 && (
                  <>
                    <h3 style={{ marginTop: 'var(--e5)' }}>Historial</h3>
                    <dl className="sum history">{only.prices.map((p) => <div key={p.id}><dt>Desde el {day(p.validFrom)}, {monthsText(p.months)}</dt><dd><Money cents={p.amountCents} /></dd></div>)}</dl>
                  </>
                )}
                {!manage && only?.prices.length === 0 && <p>Todavía no tiene precio.</p>}
              </Dialog>
            )}
          </>
        )}
      </Loaded>
    </Section>
  );
}

/** Ligas y, dentro de cada una, la tabla de categorías por año de nacimiento de cada temporada. */
function Categories({ discipline: d, manage, changed }: { discipline: Discipline; manage: boolean; changed: () => void }) {
  const { api } = useClub();
  const seasons = useClubQuery<{ seasons: Season[] }>('/seasons');
  const [leagueId, setLeagueId] = useState<string | null>(null);
  const [seasonId, setSeasonId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'league' | 'rename' | 'season' | null>(null);
  const { run, busy, error } = useAction();
  const league = d.leagues.find((l) => l.id === leagueId) ?? d.leagues[0];
  const list = seasons.data?.seasons ?? [];
  const season = list.find((s) => s.id === seasonId) ?? currentSeason(list, today());
  const finish = () => { setDialog(null); changed(); };
  return (
    <Section title="Categorías por edad" actions={manage && d.leagues.length > 0 && <button type="button" className="link" onClick={() => setDialog('league')}>Agregar liga</button>}>
      <p>El sistema ubica a cada socio según el año en que nació. Cada liga arma las suyas.</p>
      {!league ? (
        <>
          <Notice kind="info">Falta la liga. Si no compiten en ninguna, creá una que se llame «Interna»: hace falta para anotar socios.</Notice>
          {manage && <button type="button" onClick={() => setDialog('league')}>Agregar liga</button>}
        </>
      ) : (
        <Loaded query={seasons}>
          {() => !season ? (
            <>
              <Notice kind="info">Falta crear la temporada.</Notice>
              {manage && <button type="button" onClick={() => setDialog('season')}>Crear la temporada {today().slice(0, 4)}</button>}
            </>
          ) : (
            <>
              <div className="grid two">
                <Field label="Liga">
                  <select value={league.id} onChange={(e) => setLeagueId(e.target.value)}>{d.leagues.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
                </Field>
                <Field label="Temporada">
                  <select value={season.id} onChange={(e) => setSeasonId(e.target.value)}>{list.map((s) => <option key={s.id} value={s.id}>{s.year}</option>)}</select>
                </Field>
              </div>
              <AgeCategories key={`${league.id}${season.id}`} league={league} season={season} seasons={list} manage={manage} />
              {manage && (
                <div className="more-actions">
                  <button type="button" className="link" onClick={() => setDialog('rename')}>Cambiar el nombre de la liga</button>
                  {d.leagues.length > 1 && <Confirm label="Dar de baja la liga" title={`Dar de baja ${league.name}`} question="Solo se puede si no queda nadie anotado en ella." disabled={busy}
                    onConfirm={() => void run(async () => { await api(`/leagues/${league.id}`, { method: 'PATCH', body: { active: false } }); changed(); })} />}
                </div>
              )}
              <Notice>{error}</Notice>
            </>
          )}
        </Loaded>
      )}
      {dialog === 'league' && <Dialog title={`Liga nueva de ${d.name}`} onClose={() => setDialog(null)}><NameForm path={`/disciplines/${d.id}/leagues`} method="POST" label="Agregar liga" hint="Por ejemplo: LIFIPA, Asociación Platense o Interna." saved={finish} /></Dialog>}
      {dialog === 'rename' && league && <Dialog title={`Cambiar el nombre de ${league.name}`} onClose={() => setDialog(null)}><NameForm path={`/leagues/${league.id}`} method="PATCH" label="Guardar nombre" name={league.name} saved={finish} /></Dialog>}
      {dialog === 'season' && <Dialog title="Temporada nueva" onClose={() => setDialog(null)}><SeasonForm season={null} seasons={list} saved={() => { setDialog(null); seasons.reload(); }} /></Dialog>}
    </Section>
  );
}

function AgeCategories({ league, season, seasons, manage }: { league: League; season: Season; seasons: Season[]; manage: boolean }) {
  const { api } = useClub();
  const query = useClubQuery<AgeTable>(`/leagues/${league.id}/equivalences?seasonId=${season.id}`);
  // La temporada anterior, para copiarla cuando esta todavía está vacía.
  const previous = [...seasons].sort((a, b) => b.year - a.year).find((s) => s.year < season.year);
  const before = useClubQuery<AgeTable>(manage && query.data?.status === 'EMPTY' && previous ? `/leagues/${league.id}/equivalences?seasonId=${previous.id}` : null);
  const [editing, setEditing] = useState<AgeCategory | 'new' | null>(null);
  const [warnings, setWarnings] = useState<SeasonWarnings | null>(null);
  const [done, setDone] = useState('');
  const { run, busy, error } = useAction();
  const act = (path: string, body: unknown, text: string) => run(async () => {
    const result = await api<{ warnings?: SeasonWarnings }>(`/leagues/${league.id}/equivalences${path}`, { method: 'POST', body });
    setWarnings(result.warnings ?? null);
    setDone(text);
    query.reload();
  });
  return (
    <Loaded query={query}>
      {({ status, categories }) => {
        const gaps = missingYears(categories);
        const draft = status === 'DRAFT' && manage;
        const copy = previous && before.data && before.data.categories.length > 0;
        return (
          <>
            <Done>{done}</Done>
            {status === 'EMPTY' && (
              <>
                <p>La temporada {season.year} todavía no tiene categorías en {league.name}.</p>
                {copy && <p>En {previous.year} eran {listed(before.data!.categories.map((c) => c.name))}. Al copiarlas, los años se corren solos.</p>}
              </>
            )}
            {status === 'DRAFT' && <Notice kind="info">Es un borrador: hasta que se confirme, los socios de esta liga figuran sin categoría.</Notice>}
            {categories.length > 0 && (
              <Table stack caption={`Categorías ${season.year} de ${league.name}`} head={['Categoría', 'Año de nacimiento', '']}>
                {categories.map((c) => (
                  <tr key={c.id}>
                    <th scope="row" className="name">{c.name}</th>
                    <td className="main">{c.birthYearFrom === c.birthYearTo ? c.birthYearFrom : `${c.birthYearFrom} a ${c.birthYearTo}`}</td>
                    <td className="act">{draft && (
                      <>
                        <button type="button" className="link" onClick={() => { setDone(''); setEditing(c); }}>Cambiar<span className="sr"> {c.name}</span></button>
                        <button type="button" className="link" disabled={busy} onClick={() => void run(async () => { await api(`/equivalences/${c.id}`, { method: 'DELETE' }); setDone(''); query.reload(); })}>Quitar<span className="sr"> {c.name}</span></button>
                      </>
                    )}</td>
                  </tr>
                ))}
              </Table>
            )}
            {status === 'DRAFT' && gaps.length > 0 && <Notice kind="info">Quedan sin categoría los nacidos en {listed(gaps.map(String))}.</Notice>}
            <Notice>{error}</Notice>
            {manage && (
              <div className="row table-actions">
                {status === 'EMPTY' && copy && <button type="button" disabled={busy} onClick={() => void act('/copy', { fromSeasonId: previous.id, toSeasonId: season.id }, `Se copiaron las categorías de ${previous.year}. Revisalas y confirmá.`)}>Copiar las de {previous.year}</button>}
                {status === 'DRAFT' && <button type="button" disabled={busy} onClick={() => void act('/confirm', { seasonId: season.id }, `Categorías ${season.year} confirmadas.`)}>Confirmar categorías</button>}
                {status !== 'CONFIRMED' && <button type="button" className={status === 'EMPTY' && !copy ? undefined : 'secondary'} onClick={() => { setDone(''); setEditing('new'); }}>Agregar categoría</button>}
                {status === 'CONFIRMED' && <Confirm label="Corregir las categorías" title={`Corregir las categorías ${season.year}`} question="Mientras las corregís, los socios de esta liga figuran sin categoría. Al terminar hay que confirmarlas de nuevo. Las cuotas no cambian." disabled={busy}
                  onConfirm={() => void act('/reopen', { seasonId: season.id }, '')} />}
              </div>
            )}
            {warnings && <Warnings warnings={warnings} busy={busy} copy={() => void run(async () => {
              const { copiedCount } = await api<{ copiedCount: number }>(`/leagues/${league.id}/equivalences/copy-exceptions`, { method: 'POST', body: { toSeasonId: season.id } });
              setWarnings({ ...warnings, manualExceptions: { total: 0, items: [] } });
              setDone(`${plural(copiedCount, 'socio sigue', 'socios siguen')} en la categoría que tenía${copiedCount === 1 ? '' : 'n'} elegida.`);
            })} />}
            {editing && (
              <Dialog title={editing === 'new' ? `Categoría de ${league.name} ${season.year}` : `Cambiar ${editing.name}`} onClose={() => setEditing(null)}>
                <AgeCategoryForm leagueId={league.id} season={season} category={editing === 'new' ? null : editing} rows={categories} saved={(stay) => { if (!stay) setEditing(null); query.reload(); }} />
              </Dialog>
            )}
          </>
        );
      }}
    </Loaded>
  );
}

const SHOWN = 20;

/** Lo que hay que mirar después de confirmar: quién quedó afuera y quién jugaba en otra categoría a propósito. */
function Warnings({ warnings: { withoutCategory: none, manualExceptions: moved }, busy, copy }: { warnings: SeasonWarnings; busy: boolean; copy: () => void }) {
  const copyable = moved.items.filter((m) => m.copyable).length;
  return (
    <>
      {none.total > 0 && (
        <details>
          <summary>{plural(none.total, 'socio quedó', 'socios quedaron')} sin categoría</summary>
          <p>Nacieron en un año que ninguna categoría incluye.</p>
          <ul className="rows">{none.items.slice(0, SHOWN).map((p) => <li key={p.enrollmentId}>{p.name}<small className="num">{p.birthYear ? `Nació en ${p.birthYear}` : 'Sin fecha de nacimiento'}</small></li>)}</ul>
          {none.total > SHOWN && <p>Y {none.total - SHOWN} más.</p>}
        </details>
      )}
      {moved.total > 0 && (
        <>
          <h3 className="section">{plural(moved.total, 'socio jugaba', 'socios jugaban')} en otra categoría</h3>
          <p>El club lo había elegido así la temporada pasada. Ahora les corresponde la de su edad.</p>
          <ul className="rows">{moved.items.slice(0, SHOWN).map((m) => <li key={m.enrollmentId}>{m.name}<small className="num">{m.categoryName} en {m.fromSeasonYear}: {m.reason}</small></li>)}</ul>
          {moved.total > SHOWN && <p>Y {moved.total - SHOWN} más.</p>}
          {copyable > 0 && <button type="button" className="secondary" disabled={busy} onClick={copy}>Mantenerlos como estaban</button>}
        </>
      )}
    </>
  );
}
