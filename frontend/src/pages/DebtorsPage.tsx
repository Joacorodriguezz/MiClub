import { memo, useEffect, useState, type ReactNode } from 'react';
import { Link, useMatch, useNavigate } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { collectionNote, debtorQuery, debtorRows, type FilterName, FILTERS, MONTHS_OWED, NOTICES, SORTS, UNCATEGORIZED } from '../features/debtors/debtors';
import { NoticeFlow } from '../features/debtors/NoticeFlow';
import { Strip } from '../features/libreta/LibretaView';
import { Needs, useAccess } from '../features/permissions/AccessContext';
import { Dialog } from '../shared/components/Dialog';
import { CheckIcon, CloseIcon, FilterIcon, SearchIcon } from '../shared/components/icons';
import { Empty, useTitle } from '../shared/components/layout';
import { Split } from '../shared/components/Split';
import { Field, Loading, Money, Notice } from '../shared/components/ui';
import { useFilters, useListKeys, useNearEnd } from '../shared/hooks/useList';
import { usePages } from '../shared/hooks/usePages';
import { useAction } from '../shared/hooks/useQuery';
import { useWide } from '../shared/hooks/useWide';
import type { DebtorFamily, DebtorPage, DisciplinesSummary } from '../shared/types/api';
import { saveFile } from '../shared/utils/download';
import { pesos, plural, today } from '../shared/utils/format';
import { ListContext } from '../features/accounts/ListContext';

export function DebtorsPage() {
  return <Needs permission="finance.view"><Debtors /></Needs>;
}

type Chosen = ReadonlyMap<string, number>;

function Debtors() {
  const { club, api, raw } = useClub();
  const { can } = useAccess();
  const { params, set, search, setSearch } = useFilters();
  const wide = useWide();
  const navigate = useNavigate();
  const openId = useMatch('/deudores/:id')?.params.id ?? null;
  const person = params.get('socio');
  useTitle('Deudores');
  useListKeys(wide);

  const query = debtorQuery(params).toString();
  const load = (paging: string, signal?: AbortSignal) => api<DebtorPage>(`/debtors/families?${query}${query && '&'}${paging}`, { signal });
  const list = usePages<DebtorPage, DebtorFamily>({
    key: `${club.id}:${query}`, load, items: (p) => p.families, next: (p) => (p.nextCursor ? `cursor=${encodeURIComponent(p.nextCursor)}` : null),
  });
  const { page, rows, stale } = list;
  const summary = useClubQuery<DisciplinesSummary>('/disciplines-summary');

  // Lo elegido sobrevive a cambiar de filtro: se puede juntar gente de varias categorías.
  const [chosen, setChosen] = useState<Chosen>(new Map());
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

  // En la computadora siempre hay una ficha abierta: la primera, hasta que se elija otra.
  const first = rows[0]?.accountId;
  useEffect(() => {
    if (wide && !openId && first && !stale) navigate({ pathname: `/deudores/${first}`, search: params.toString() }, { replace: true });
  }, [wide, openId, first, stale]); // eslint-disable-line react-hooks/exhaustive-deps -- solo al aparecer la primera fila

  const end = useNearEnd(list.hasMore, wide, list.more);
  const kept = new URLSearchParams(params);
  kept.delete('socio');
  const chips = activeFilters(params, summary.data);
  const fields = <FilterFields params={params} set={set} summary={summary.data} />;
  const filtered = chips.length > 0 || params.has('buscar');

  const pane = (
    <>
      <header className="band slim">
        <div className="search-line">
          <label className="search"><SearchIcon /><span className="sr">Buscar por nombre, familia o DNI</span>
            <input type="search" placeholder="Nombre o DNI" autoComplete="off" enterKeyHint="search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <button type="button" className="open-filters" onClick={() => setFiltering(true)}><FilterIcon />Filtros{chips.length > 0 && ` (${chips.length})`}</button>
        </div>
      </header>
      {wide && <div className="filters-inline">{fields}</div>}
      <div className="list-head">
        <h1>Deudores</h1>
        {page && page.total > 0 && <p role="status"><b className="num">{plural(page.total, 'familia debe', 'familias deben')} {pesos(page.totalOverdueCents)}</b></p>}
        <Chips chips={chips} set={set} />
        {page && page.total > 0 && (
          <>
            {selectable && (everyone
              ? <button type="button" className="link" onClick={() => setChosen(new Map())}>Quitar la selección</button>
              : <button type="button" className="link" disabled={all.busy || stale} onClick={chooseAll}>{all.busy ? 'Eligiendo…' : page.total === 1 ? 'Elegir a la familia' : `Elegir las ${page.total.toLocaleString('es-AR')} familias`}</button>)}
            {!filtered && <button type="button" className="link" disabled={exporting.busy} onClick={() => void exporting.run(async () =>
              saveFile(await (await raw('/accounts/export.csv?status=IN_ARREARS')).blob(), 'deudores.csv'))}>Bajar a Excel</button>}
          </>
        )}
        <Notice>{all.error || exporting.error}</Notice>
        {list.error && <Notice>{list.error} <button type="button" className="link" onClick={list.reload}>Reintentar</button></Notice>}
      </div>
      {!page && !list.error && <div className="list-head"><Loading label="Buscando deudores…" /></div>}
      {page?.total === 0 && (
        <div className="list-head">
          {filtered ? (
            <Empty title="Nadie coincide con esa búsqueda" actions={<button type="button" className="secondary" onClick={() => { setSearch(''); set({ buscar: '', ...Object.fromEntries(FILTERS.map((f) => [f, ''])) }); }}>Quitar filtros</button>}>
              Probá solo con el apellido o quitá algún filtro.
            </Empty>
          ) : <Empty title="Nadie tiene cuotas vencidas">Cuando una cuota pase su vencimiento sin pagarse, la familia aparece acá.</Empty>}
        </div>
      )}
      <ol className={stale ? 'stale' : undefined} aria-busy={stale}>
        {rows.map((f) => (
          <Family key={f.accountId} family={f} search={kept.toString()} chosen={chosen.has(f.accountId)} onToggle={selectable ? toggle : undefined}
            current={openId === f.accountId ? person ?? '' : null} />
        ))}
      </ol>
      {list.hasMore && <div className="more" ref={end}><button type="button" className="secondary" onClick={list.more}>Mostrar más, quedan {(page!.total - rows.length).toLocaleString('es-AR')}</button></div>}
      <p className="keys"><kbd>/</kbd> buscar <kbd>↑</kbd><kbd>↓</kbd> recorrer{selectable && <> <kbd>espacio</kbd> elegir</>}{can('payments.record') && <> <kbd>P</kbd> registrar pago</>}</p>
    </>
  );

  return (
    <ListContext.Provider value={{ base: '/deudores', label: 'Deudores', search: kept.toString(), changed: list.reload }}>
      <Split openId={openId} list={pane} empty="Elegí una familia de la lista para ver su libreta." className={chosen.size > 0 ? 'choosing' : ''} />
      {chosen.size > 0 && (wide || !openId) && (
        <div className="selection" role="region" aria-label="Familias elegidas">
          <p role="status"><b className="num">{plural(chosen.size, 'familia', 'familias')}</b><small className="num">En total deben {pesos(chosenCents)}</small></p>
          <button type="button" className="link" onClick={() => setChosen(new Map())}>Quitar</button>
          <button type="button" onClick={() => setNoticing([...chosen.keys()])}>Avisar</button>
        </div>
      )}
      {noticing && <NoticeFlow accountIds={noticing} onNoticed={() => undefined} onClose={() => { setNoticing(null); setChosen(new Map()); list.reload(); }} />}
      {filtering && (
        <Dialog title="Filtros" onClose={() => setFiltering(false)}>
          <div className="form">
            {fields}
            <button type="button" className="wide" onClick={() => setFiltering(false)}>{stale || !page ? 'Ver resultados' : `Ver ${plural(page.total, 'familia', 'familias')}`}</button>
          </div>
        </Dialog>
      )}
    </ListContext.Provider>
  );
}

/** Memorizada: marcar una familia no vuelve a dibujar las otras. `current` es null si no está abierta. */
const Family = memo(function Family({ family: f, search, chosen, onToggle, current }: {
  family: DebtorFamily; search: string; chosen: boolean; onToggle?: (family: DebtorFamily) => void; current: string | null;
}) {
  const rows = debtorRows(f);
  const together = rows.length > 1;
  const note = collectionNote(f);
  const open = current === null ? null : rows.some((r) => r.personId === current) ? current : rows[0]?.personId ?? null;
  return (
    <li className={`entry${onToggle ? ' choosable' : ''}${together ? ' together' : ''}${chosen ? ' on' : ''}`}>
      {onToggle && (
        <label className="check">
          <input type="checkbox" checked={chosen} onChange={() => onToggle(f)} /><span className="box"><CheckIcon size={18} /></span>
          <span className="sr">Elegir a {f.name}</span>
        </label>
      )}
      <div>
        {together && <p className="together-head"><b>{f.name}</b><b><Money cents={f.overdueCents} /></b></p>}
        {rows.map((r, i) => {
          const to = new URLSearchParams(search);
          if (r.personId) to.set('socio', r.personId);
          return (
            <Link key={r.personId ?? 'cuenta'} className="person" to={{ pathname: `/deudores/${f.accountId}`, search: to.toString() }}
              data-id={i === 0 ? f.accountId : undefined} aria-current={current !== null && r.personId === open ? 'true' : undefined}>
              <span>{r.name}</span><Money cents={r.amountCents} /><span>{r.detail}</span><Strip tira={r.tira} monthsOwed={r.monthsOwed} />
            </Link>
          );
        })}
        {note && <p className="entry-note">{note}</p>}
      </div>
    </li>
  );
}, (a, b) => a.family === b.family && a.search === b.search && a.chosen === b.chosen && a.current === b.current && Boolean(a.onToggle) === Boolean(b.onToggle));

type SetFilters = (changes: Partial<Record<FilterName, string>>) => void;

function activeFilters(params: URLSearchParams, summary: DisciplinesSummary | null): [string, string][] {
  const get = (name: FilterName) => params.get(name) ?? '';
  const chips: [string, string | undefined][] = [
    ['disciplina', summary?.disciplines.find((d) => d.disciplineId === get('disciplina'))?.disciplineName],
    ['categoria', get('categoria') === UNCATEGORIZED ? 'Sin categoría' : get('categoria').slice(37)],
    ['nacio', get('nacio') && `Nacidos en ${get('nacio')}`],
    ['meses', get('meses') in MONTHS_OWED ? `Debe ${MONTHS_OWED[get('meses') as unknown as keyof typeof MONTHS_OWED]}` : undefined],
    ['aviso', get('aviso') in NOTICES ? NOTICES[get('aviso') as keyof typeof NOTICES][1] : undefined],
  ];
  return chips.filter((c): c is [string, string] => Boolean(c[1]));
}

const Chips = ({ chips, set }: { chips: [string, string][]; set: SetFilters }) => chips.length === 0 ? null : (
  <div className="chips">
    {chips.map(([name, text]) => (
      <button key={name} type="button" aria-label={`Quitar filtro ${text}`} onClick={() => set(name === 'disciplina' ? { disciplina: '', categoria: '' } : { [name]: '' })}>{text}<CloseIcon size={16} /></button>
    ))}
  </div>
);

const YEARS = Array.from({ length: 90 }, (_, i) => String(Number(today().slice(0, 4)) - 2 - i));

function FilterFields({ params, set, summary }: { params: URLSearchParams; set: SetFilters; summary: DisciplinesSummary | null }) {
  const discipline = params.get('disciplina') ?? '';
  const select = (name: FilterName, label: string, any: string | null, options: ReactNode, changes: (value: string) => Parameters<SetFilters>[0] = (value) => ({ [name]: value })) => (
    <Field label={label}><select value={params.get(name) ?? ''} onChange={(e) => set(changes(e.target.value))}>{any !== null && <option value="">{any}</option>}{options}</select></Field>
  );
  const groups = summary?.disciplines.filter((d) => !discipline || d.disciplineId === discipline) ?? [];
  const has = (summary?.disciplines.length ?? 0) > 0;
  return (
    <>
      {has && select('disciplina', 'Disciplina', 'Todas', summary!.disciplines.map((d) => <option key={d.disciplineId} value={d.disciplineId}>{d.disciplineName}</option>), (value) => ({ disciplina: value, categoria: '' }))}
      {has && select('categoria', 'Categoría', 'Todas', <>
        <option value={UNCATEGORIZED}>Sin categoría</option>
        {groups.flatMap((d) => {
          const own = summary!.categories.filter((c) => c.disciplineId === d.disciplineId && c.category !== null);
          return [...new Map(own.map((c) => [c.leagueId, c.leagueName]))].map(([leagueId, leagueName]) => (
            <optgroup key={leagueId} label={`${d.disciplineName}, ${leagueName}`}>
              {own.filter((c) => c.leagueId === leagueId).map((c) => <option key={c.category} value={`${leagueId}|${c.category}`}>{c.category}</option>)}
            </optgroup>
          ));
        })}
      </>)}
      {select('nacio', 'Año de nacimiento', 'Todos', YEARS.map((y) => <option key={y}>{y}</option>))}
      {select('meses', 'Meses que debe', 'Cualquiera', Object.entries(MONTHS_OWED).map(([v, t]) => <option key={v} value={v}>{t}</option>))}
      {select('aviso', 'Aviso', 'Cualquiera', Object.entries(NOTICES).map(([v, [, t]]) => <option key={v} value={v}>{t}</option>))}
      {select('orden', 'Orden', null, Object.entries(SORTS).map(([v, [api, t]]) => <option key={v} value={api === 'debt' ? '' : v}>{t}</option>))}
    </>
  );
}
