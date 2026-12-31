import { memo, useState } from 'react';
import { Link, useMatch } from 'react-router-dom';
import { ListContext } from '../features/accounts/ListContext';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { contactState, debtorLabel, debtorQuery, type FilterName, FILTERS, MONTHS_OWED, NOTICES, SORTS } from '../features/debtors/debtors';
import { NoticeFlow } from '../features/debtors/NoticeFlow';
import { PERSON_STATUS } from '../features/people/person';
import { Needs, useAccess } from '../features/permissions/AccessContext';
import { SportPickers } from '../features/sports/SportPickers';
import { sportFilter } from '../features/sports/sportFilter';
import { Dialog } from '../shared/components/Dialog';
import { CheckIcon } from '../shared/components/icons';
import { Empty, PageHeader } from '../shared/components/layout';
import { Chips, Pick, SearchBar } from '../shared/components/lists';
import { Split } from '../shared/components/Split';
import { Loading, Money, Notice } from '../shared/components/ui';
import { useFilters, useListKeys, useNearEnd } from '../shared/hooks/useList';
import { usePages } from '../shared/hooks/usePages';
import { useAction } from '../shared/hooks/useQuery';
import type { Category, DebtorFamily, DebtorPage, DisciplinesSummary, FamilyTabs, SportInUse } from '../shared/types/api';
import { saveFile } from '../shared/utils/download';
import { pesos, plural, shortDay, today } from '../shared/utils/format';

export function DebtorsPage() {
  return <Needs permission="finance.view"><Debtors /></Needs>;
}

type Chosen = ReadonlyMap<string, number>;
const NOBODY: Chosen = new Map();
const SITUATIONS = [['ACTIVE', PERSON_STATUS.ACTIVE], ['SUSPENDED', PERSON_STATUS.SUSPENDED], ['INACTIVE', PERSON_STATUS.INACTIVE]] as const;
const CONTACT = Object.entries(NOTICES).map(([value, [, text]]) => [value, text] as const);
const ORDERS = Object.entries(SORTS).filter(([value]) => value !== 'deuda').map(([value, [, text]]) => [value, text] as const);
const YEARS = Array.from({ length: 90 }, (_, i) => String(Number(today().slice(0, 4)) - 2 - i)).map((year) => [year, year] as const);

function Debtors() {
  const { club, api, raw } = useClub();
  const { can } = useAccess();
  const { params, set, search, setSearch } = useFilters();
  const openId = useMatch('/deudores/:id')?.params.id ?? null;
  useListKeys();

  const query = debtorQuery(params).toString();
  const load = (paging: string, signal?: AbortSignal) => api<DebtorPage>(`/debtors/families?${query}${query && '&'}${paging}`, { signal });
  const list = usePages<DebtorPage, DebtorFamily>({
    key: `${club.id}:${query}`, load, items: (p) => p.families, next: (p) => (p.nextCursor ? `cursor=${encodeURIComponent(p.nextCursor)}` : null),
  });
  const { page, rows, stale } = list;
  // Las páginas siguientes no traen los totales: quedan los de la primera.
  const [tabs, setTabs] = useState<FamilyTabs | null>(null);
  if (page?.tabs && page.tabs !== tabs) setTabs(page.tabs);
  const summary = useClubQuery<DisciplinesSummary>('/disciplines-summary').data;
  const types = useClubQuery<{ categories: Category[] }>(can('members.view') ? '/categories' : null).data?.categories ?? [];
  const names = new Map(summary?.disciplines.map((d) => [d.disciplineId, d.disciplineName]));
  const inUse: SportInUse[] = summary?.categories.map((c) => ({ ...c, disciplineName: names.get(c.disciplineId) ?? '' })) ?? [];
  const { leagues, league } = sportFilter(params, inUse);

  // Lo elegido sobrevive a cambiar de filtro: se puede juntar gente de varias categorías.
  const [chosen, setChosen] = useState<Chosen>(NOBODY);
  const [noticing, setNoticing] = useState<string[] | null>(null);
  const [filtering, setFiltering] = useState(false);
  const all = useAction();
  const exporting = useAction();
  const selectable = can('debtors.notify');
  const toggle = (family: DebtorFamily) => setChosen((current) => {
    const next = new Map(current);
    if (!next.delete(family.accountId)) next.set(family.accountId, family.overdueCents);
    return next;
  });
  const chooseAll = () => void all.run(async () => {
    const next = new Map(chosen);
    let cursor: string | null = null;
    do {
      const part: DebtorPage = await load(`limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      part.families.forEach((f) => next.set(f.accountId, f.overdueCents));
      cursor = part.nextCursor;
    } while (cursor);
    setChosen(next);
  });
  const everyone = page !== null && !list.hasMore && rows.length > 0 && rows.every((f) => chosen.has(f.accountId));
  const chosenCents = [...chosen.values()].reduce((sum, cents) => sum + cents, 0);

  const end = useNearEnd(list.hasMore, list.more);
  const value = (name: FilterName) => params.get(name) ?? '';
  const chips = ([
    ['liga', leagues.get(league)],
    ['tipo', types.find((t) => t.id === value('tipo'))?.name],
    ['situacion', SITUATIONS.find(([v]) => v === value('situacion'))?.[1]],
    ['nacio', value('nacio') && `Nacidos en ${value('nacio')}`],
    ['aviso', CONTACT.find(([v]) => v === value('aviso'))?.[1]],
  ] as const).flatMap(([name, text]) => (text ? [{ text, remove: () => set({ [name]: '' }) }] : []));
  const filtered = debtorQuery(new URLSearchParams([...params].filter(([name]) => name !== 'orden'))).size > 0;
  const clear = () => { setSearch(''); set({ buscar: '', ...Object.fromEntries(FILTERS.map((f) => [f, ''])) }); };
  const kept = params.toString();

  return (
    <ListContext.Provider value={{ base: '/deudores', label: 'Deudores', search: kept, changed: list.reload }}>
      <Split openId={openId}>
        <PageHeader title="Deudores" actions={(page?.total ?? 0) > 0 && !filtered && (
          <button type="button" className="secondary" disabled={exporting.busy} onClick={() => void exporting.run(async () =>
            saveFile(await (await raw('/accounts/export.csv?status=IN_ARREARS')).blob(), 'deudores.csv'))}>Exportar</button>
        )} />
        <SearchBar value={search} onChange={setSearch} onFilters={() => setFiltering(true)}>
          <SportPickers params={params} set={set} inUse={inUse} />
          <Chips chips={chips} />
        </SearchBar>
        <Notice>{all.error || exporting.error}</Notice>
        {list.error && <Notice>{list.error} <button type="button" className="link" onClick={list.reload}>Reintentar</button></Notice>}
        {page && <p className="sr" role="status">{plural(page.totalPeople, 'socio debe', 'socios deben')} {pesos(page.totalOverdueCents)}</p>}
        {tabs && (tabs.all.families > 0 || params.has('meses')) && <Tabs tabs={tabs} value={params.get('meses') ?? ''} choose={(meses) => set({ meses })} />}
        {!page && !list.error && <Loading label="Buscando deudores…" />}
        {page?.total === 0 && (filtered ? (
          <Empty title="Nadie coincide con esa búsqueda" actions={<button type="button" className="secondary" onClick={clear}>Quitar filtros</button>}>Probá solo con el apellido o quitá algún filtro.</Empty>
        ) : <Empty settled title="Nadie tiene cuotas vencidas">Cuando una cuota pase su vencimiento sin pagarse, el socio aparece acá.</Empty>)}
        {page !== null && page.total > 0 && (
          <table className={`stack${selectable ? ' pick' : ''}${stale ? ' stale' : ''}`} aria-busy={stale}>
            <thead>
              <tr>
                {selectable && <th className="ck"><label className="check">
                  <input type="checkbox" checked={everyone} disabled={all.busy || stale} onChange={() => (everyone ? setChosen(NOBODY) : chooseAll())} /><span className="box"><CheckIcon size={14} /></span>
                  <span className="sr">{all.busy ? 'Eligiendo…' : 'Elegir a todos'}</span>
                </label></th>}
                <SortHead by="nombre" params={params} set={set}>Socio</SortHead>
                <th scope="col">Disciplina y categoría</th>
                <SortHead by="meses" num params={params} set={set}>Meses que debe</SortHead>
                <SortHead by="antigua" params={params} set={set}>Debe desde</SortHead>
                <th scope="col">Contacto</th>
                <SortHead by="deuda" num params={params} set={set}>Deuda</SortHead>
              </tr>
            </thead>
            <tbody>
              {rows.map((f) => <Family key={f.accountId} family={f} search={kept} chosen={chosen.has(f.accountId)} onToggle={selectable ? toggle : undefined} />)}
            </tbody>
          </table>
        )}
        {list.hasMore && <div className="more" ref={end}><button type="button" className="secondary" onClick={list.more}>Mostrar más, quedan {(page!.total - rows.length).toLocaleString('es-AR')}</button></div>}
        {chosen.size > 0 && (
          <div className="selection" role="region" aria-label="Elegidos para avisar">
            <p role="status"><b>{plural(chosen.size, 'elegido', 'elegidos')}</b><small>{pesos(chosenCents)}</small></p>
            <button type="button" className="link" onClick={() => setChosen(NOBODY)}>Quitar</button>
            <button type="button" onClick={() => setNoticing([...chosen.keys()])}>Avisar</button>
          </div>
        )}
      </Split>
      {noticing && <NoticeFlow accountIds={noticing} onNoticed={() => undefined} onClose={() => { setNoticing(null); setChosen(NOBODY); list.reload(); }} />}
      {filtering && (
        <Dialog title="Filtros" onClose={() => setFiltering(false)}>
          <div className="form">
            {leagues.size > 1 && <Pick label="Liga" all="Todas" value={league} options={[...leagues]} onChange={(liga) => set({ liga, categoria: '' })} />}
            {types.length > 0 && <Pick label="Tipo de socio" value={value('tipo')} options={types.map((t) => [t.id, t.name] as const)} onChange={(tipo) => set({ tipo })} />}
            <Pick label="Situación" all="Todas" value={value('situacion')} options={SITUATIONS} onChange={(situacion) => set({ situacion })} />
            <Pick label="Año de nacimiento" value={value('nacio')} options={YEARS} onChange={(nacio) => set({ nacio })} />
            <Pick label="Contacto" all="Cualquiera" value={value('aviso')} options={CONTACT} onChange={(aviso) => set({ aviso })} />
            <Pick label="Orden" all={SORTS.deuda[1]} value={value('orden')} options={ORDERS} onChange={(orden) => set({ orden })} />
            <button type="button" className="wide" onClick={() => setFiltering(false)}>{stale || !page ? 'Ver resultados' : `Ver ${plural(page.totalPeople, 'socio', 'socios')}`}</button>
          </div>
        </Dialog>
      )}
    </ListContext.Provider>
  );
}

function Tabs({ tabs, value, choose }: { tabs: FamilyTabs; value: string; choose: (months: string) => void }) {
  const total = (months: string) => tabs.byMonths.find((t) => String(t.months) === months) ?? { people: 0, overdueCents: 0 };
  const items = [['', 'Todos', tabs.all] as const, ...['1', '2', '3', '4', '0'].map((m) => [m, MONTHS_OWED[m as unknown as keyof typeof MONTHS_OWED], total(m)] as const)];
  return (
    <div className="tabs" role="group" aria-label="Meses que debe">
      {/* «Otros cargos» solo si alguien debe algo que no es de un mes. */}
      {items.filter(([m, , t]) => m !== '0' || t.people > 0 || value === '0').map(([m, label, t]) => (
        <button key={m} type="button" aria-pressed={value === m} onClick={() => choose(m)}><b>{label}</b><small>{t.people.toLocaleString('es-AR')}, {pesos(t.overdueCents)}</small></button>
      ))}
    </div>
  );
}

/** Encabezado que ordena. Cada orden tiene un solo sentido: el que sirve para cobrar. */
function SortHead({ by, num, params, set, children }: { by: keyof typeof SORTS; num?: boolean; params: URLSearchParams; set: SetFilters; children: string }) {
  const current = (params.get('orden') || 'deuda') === by;
  const direction = by === 'nombre' || by === 'antigua' ? 'ascending' : 'descending';
  return (
    <th scope="col" className={num ? 'num' : undefined} aria-sort={current ? direction : undefined}>
      <button type="button" className="sort" onClick={() => set({ orden: by === 'deuda' ? '' : by })}>{children}{current && <span aria-hidden="true"> {direction === 'ascending' ? '↑' : '↓'}</span>}</button>
    </th>
  );
}

/** Un socio, o quienes comparten una cuenta. Memorizado: marcar uno no vuelve a dibujar los otros. */
const Family = memo(function Family({ family: f, search, chosen, onToggle }: { family: DebtorFamily; search: string; chosen: boolean; onToggle?: (family: DebtorFamily) => void }) {
  const { name, names, sports } = debtorLabel(f);
  return (
    <tr className={chosen ? 'row-link entry on' : 'row-link entry'}>
      {onToggle && (
        <td className="ck"><label className="check">
          <input type="checkbox" checked={chosen} onChange={() => onToggle(f)} /><span className="box"><CheckIcon size={14} /></span>
          <span className="sr">Elegir a {names ? `${name} (${names})` : name}</span>
        </label></td>
      )}
      <th scope="row" className="name"><Link className="open" to={{ pathname: `/deudores/${f.accountId}`, search }} data-id={f.accountId}>{name}</Link>{names && <small>{names}</small>}</th>
      <td className="under">{sports}</td>
      <td className="num side">{f.monthsOwed > 0 ? f.monthsOwed : '–'}{f.monthsOwed > 0 && <span className="unit"> {f.monthsOwed === 1 ? 'mes' : 'meses'}</span>}</td>
      <td className="off-phone">{f.oldestDueDate && shortDay(f.oldestDueDate)}</td>
      <td className="under">{contactState(f)}</td>
      <td className="num main"><Money cents={f.overdueCents} strong /></td>
    </tr>
  );
}, (a, b) => a.family === b.family && a.search === b.search && a.chosen === b.chosen && Boolean(a.onToggle) === Boolean(b.onToggle));

type SetFilters = (changes: Partial<Record<FilterName, string>>) => void;
