import { useState } from 'react';
import { Link, useMatch } from 'react-router-dom';
import { ListContext } from '../features/accounts/ListContext';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { NewPerson } from '../features/people/NewPerson';
import { dniText, duesText, PERSON_STATUS, sportsText } from '../features/people/person';
import { Needs, useAccess } from '../features/permissions/AccessContext';
import { Dialog } from '../shared/components/Dialog';
import { Empty, PageHeader } from '../shared/components/layout';
import { Chips, SearchBar } from '../shared/components/lists';
import { Split } from '../shared/components/Split';
import { Field, Loading, Money, Notice } from '../shared/components/ui';
import { useFilters, useListKeys, useNearEnd } from '../shared/hooks/useList';
import { usePages } from '../shared/hooks/usePages';
import { useAction } from '../shared/hooks/useQuery';
import type { Category, DniConflicts, MissingDni, PersonRow, SportInUse } from '../shared/types/api';
import { saveFile } from '../shared/utils/download';
import { plural } from '../shared/utils/format';

const DUES = [['UP_TO_DATE', 'Al día'], ['WITH_DEBT', 'Con deuda'], ['IN_ARREARS', 'Con cuotas vencidas']] as const;
const SITUATIONS = [['ACTIVE', PERSON_STATUS.ACTIVE], ['SUSPENDED', PERSON_STATUS.SUSPENDED], ['INACTIVE', PERSON_STATUS.INACTIVE]] as const;
/** Valor de «sin disciplina» o «sin categoría» en la dirección. No puede ser el nombre de una categoría. */
const NONE = '-';

export function PeoplePage() {
  return <Needs permission="members.view"><People /></Needs>;
}

/** Socios: un renglón por persona, con lo que hace en el club y cómo está con la cuota. */
function People() {
  const { club, api, raw } = useClub();
  const { can } = useAccess();
  // «Ver padrón» no trae la plata: sin «Ver deudas y pagos» no hay importes ni estado de la cuota.
  const money = can('finance.view');
  const { params, set, search, setSearch } = useFilters();
  const person = useMatch('/socios/:id')?.params.id;
  const account = useMatch('/cuentas/:id')?.params.id;
  const types = useClubQuery<{ categories: Category[] }>('/categories');
  const inUse = useClubQuery<{ sports: SportInUse[] }>('/people/sports').data?.sports ?? [];
  const [adding, setAdding] = useState(false);
  const [filtering, setFiltering] = useState(false);
  const exporting = useAction();
  const missing = useClubQuery<MissingDni>('/people/missing-dni').data?.total ?? 0;
  const repeated = useClubQuery<DniConflicts>('/people/dni-conflicts').data?.groups ?? [];
  const dni = missing + repeated.reduce((sum, g) => sum + g.people.length, 0);
  useListKeys();

  const value = (name: string) => params.get(name) ?? '';
  const discipline = value('disciplina');
  const category = discipline === NONE ? '' : value('categoria');
  const dues = money && DUES.find(([v]) => v === value('estado'));
  const situation = SITUATIONS.find(([v]) => v === value('situacion'));
  const played = inUse.filter((s) => !discipline || s.disciplineId === discipline);
  const leagues = discipline ? new Map(played.map((s) => [s.leagueId, s.leagueName])) : new Map<string, string>();
  const league = leagues.has(value('liga')) ? value('liga') : '';
  const names = [...new Set(played.filter((s) => !league || s.leagueId === league).flatMap((s) => s.category ?? []))].sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));

  const filters = new URLSearchParams();
  if (value('buscar').trim()) filters.set('search', value('buscar').trim());
  if (discipline === NONE) filters.set('withoutDiscipline', 'true'); else if (discipline) filters.set('disciplineId', discipline);
  if (league) filters.set('leagueId', league);
  if (category === NONE) filters.set('uncategorized', 'true'); else if (category) filters.set('category', category);
  if (dues) filters.set('status', dues[0]);
  if (value('tipo')) filters.set('categoryId', value('tipo'));
  if (situation) filters.set('memberStatus', situation[0]);
  const query = filters.toString();
  const list = usePages<{ total: number; people: PersonRow[] }, PersonRow>({
    key: `${club.id}:${query}`, load: (paging, signal) => api(`/people?${query}${query && '&'}${paging}`, { signal }),
    items: (p) => p.people, next: (p, loaded) => (loaded < p.total ? `offset=${loaded}` : null),
  });
  const { page, rows, stale } = list;
  const end = useNearEnd(list.hasMore, list.more);
  const kept = params.toString();
  const type = types.data?.categories.find((c) => c.id === value('tipo'))?.name;
  const chips = [
    ...(league ? [{ text: leagues.get(league)!, remove: () => set({ liga: '' }) }] : []),
    ...(type ? [{ text: type, remove: () => set({ tipo: '' }) }] : []),
    ...(dues ? [{ text: dues[1], remove: () => set({ estado: '' }) }] : []),
    ...(situation ? [{ text: situation[1], remove: () => set({ situacion: '' }) }] : []),
  ];
  const count = page ? plural(page.total, 'socio', 'socios') : '';

  return (
    <ListContext.Provider value={{ base: '/socios', label: 'Socios', search: kept, changed: list.reload }}>
      <Split openId={person ?? account ?? null}>
        <PageHeader title="Socios" actions={<>
          {can('members.edit') && <button type="button" onClick={() => setAdding(true)}>Agregar socio</button>}
          {page && page.total > 0 && <button type="button" className="secondary" disabled={exporting.busy} onClick={() => void exporting.run(async () =>
            saveFile(await (await raw(`/people/export.csv?${query}`)).blob(), 'socios.csv'))}>Exportar</button>}
        </>}>
          {page && page.total > 0 && <p role="status">{count}</p>}
          {page && page.total > 0 && dni > 0 && <p><Link className="tap" to="/socios/dni">Revisar el DNI de {plural(dni, 'socio', 'socios')}</Link></p>}
        </PageHeader>
        <SearchBar value={search} onChange={setSearch} onFilters={() => setFiltering(true)}>
          {inUse.length > 0 && (
            <div className="pickers">
              <select aria-label="Disciplina" value={discipline} onChange={(e) => set({ disciplina: e.target.value, liga: '', categoria: '' })}>
                <option value="">Toda disciplina</option>
                {[...new Map(inUse.map((s) => [s.disciplineId, s.disciplineName]))].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                <option value={NONE}>Sin disciplina</option>
              </select>
              <select aria-label="Categoría" value={category} disabled={discipline === NONE} onChange={(e) => set({ categoria: e.target.value })}>
                <option value="">Toda categoría</option>
                {names.map((name) => <option key={name} value={name}>{name}</option>)}
                <option value={NONE}>Sin categoría</option>
              </select>
            </div>
          )}
          <Chips chips={chips} />
        </SearchBar>
        <Notice>{exporting.error}</Notice>
        {list.error && <Notice>{list.error} <button type="button" className="link" onClick={list.reload}>Reintentar</button></Notice>}
        {!page && !list.error && <Loading label="Buscando socios…" />}
        {page?.total === 0 && (query ? (
          <Empty title="Nadie coincide con esa búsqueda" actions={<button type="button" className="secondary" onClick={() => { setSearch(''); set({ buscar: '', disciplina: '', liga: '', categoria: '', estado: '', tipo: '', situacion: '' }); }}>Quitar filtros</button>}>
            Probá con otra parte del nombre o con el DNI.
          </Empty>
        ) : (
          <Empty title="Todavía no hay socios" actions={can('members.edit') && <Link className="button secondary" to="/importar">Importar planilla</Link>}>{can('members.edit') ? 'Si ya tienen un Excel, subilo como está.' : 'Los carga quien tiene permiso para editar el padrón.'}</Empty>
        ))}
        {page !== null && page.total > 0 && (
          <table className={stale ? 'stack stale' : 'stack'} aria-busy={stale}>
            <thead><tr><th scope="col">Socio</th><th scope="col">Disciplina y categoría</th><th scope="col">DNI</th>{money && <><th scope="col">Cuota</th><th scope="col" className="num">Debe</th></>}</tr></thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} className="row-link entry">
                  <th scope="row" className="name"><Link className="open" to={{ pathname: `/socios/${p.id}`, search: kept }} data-id={p.id}>{p.lastName}, {p.firstName}</Link>{p.status !== 'ACTIVE' && <small>{PERSON_STATUS[p.status]}</small>}</th>
                  <td className="under">{sportsText(p.sports)}</td>
                  <td className="off-phone">{p.dni ? dniText(p.dni) : 'Falta'}</td>
                  {money && <>
                    <td className="side">{duesText(p)}</td>
                    <td className="num main">{p.debtCents! > 0 && <Money cents={p.debtCents!} strong />}</td>
                  </>}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {list.hasMore && <div className="more" ref={end}><button type="button" className="secondary" onClick={list.more}>Mostrar más, quedan {(page!.total - rows.length).toLocaleString('es-AR')}</button></div>}
      </Split>
      {adding && (
        <Dialog title="Agregar un socio" onClose={() => setAdding(false)}>
          {types.data ? <NewPerson categories={types.data.categories} saved={() => { setAdding(false); list.reload(); }} /> : types.error ? <Notice>{types.error}</Notice> : <Loading />}
        </Dialog>
      )}
      {filtering && (
        <Dialog title="Filtros" onClose={() => setFiltering(false)}>
          <div className="form">
            {leagues.size > 1 && <Pick label="Liga" value={league} options={[...leagues]} onChange={(liga) => set({ liga, categoria: '' })} />}
            {money && <Pick label="Cuota" value={dues ? dues[0] : ''} options={DUES} onChange={(estado) => set({ estado })} />}
            <Pick label="Tipo de socio" value={value('tipo')} options={types.data?.categories.map((c) => [c.id, c.name] as const) ?? []} onChange={(tipo) => set({ tipo })} />
            <Pick label="Situación" all="Todos menos las bajas" value={situation?.[0] ?? ''} options={SITUATIONS} onChange={(situacion) => set({ situacion })} />
            <button type="button" className="wide" onClick={() => setFiltering(false)}>{stale || !page ? 'Ver resultados' : `Ver ${count}`}</button>
          </div>
        </Dialog>
      )}
    </ListContext.Provider>
  );
}

const Pick = ({ label, all = 'Todos', value, options, onChange }: { label: string; all?: string; value: string; options: readonly (readonly [string, string])[]; onChange: (value: string) => void }) => (
  <Field label={label}><select value={value} onChange={(e) => onChange(e.target.value)}><option value="">{all}</option>{options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}</select></Field>
);
