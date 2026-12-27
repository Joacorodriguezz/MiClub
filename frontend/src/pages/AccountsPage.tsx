import { useEffect, useState } from 'react';
import { Link, useMatch, useNavigate } from 'react-router-dom';
import { ListContext } from '../features/accounts/ListContext';
import { NewAccount } from '../features/accounts/NewAccount';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { Needs, useAccess } from '../features/permissions/AccessContext';
import { Dialog } from '../shared/components/Dialog';
import { FilterIcon, SearchIcon } from '../shared/components/icons';
import { Empty, useTitle } from '../shared/components/layout';
import { Split } from '../shared/components/Split';
import { Field, Loading, Money, Notice } from '../shared/components/ui';
import { useFilters, useListKeys, useNearEnd } from '../shared/hooks/useList';
import { usePages } from '../shared/hooks/usePages';
import { useAction } from '../shared/hooks/useQuery';
import { useWide } from '../shared/hooks/useWide';
import type { AccountRow, Category } from '../shared/types/api';
import { saveFile } from '../shared/utils/download';
import { plural } from '../shared/utils/format';

const STATUSES = [['UP_TO_DATE', 'Al día'], ['WITH_DEBT', 'Con deuda'], ['IN_ARREARS', 'Con cuotas vencidas']] as const;

export function AccountsPage() {
  return <Needs permission="members.view"><Accounts /></Needs>;
}

function Accounts() {
  const { club, api, raw } = useClub();
  const { can } = useAccess();
  // «Ver padrón» no trae la plata: sin «Ver deudas y pagos» no hay importes, estado ni planilla.
  const money = can('finance.view');
  const { params, set, search, setSearch } = useFilters();
  const wide = useWide();
  const navigate = useNavigate();
  const openId = useMatch('/cuentas/:id')?.params.id ?? null;
  const categories = useClubQuery<{ categories: Category[] }>('/categories');
  const [adding, setAdding] = useState(false);
  const [filtering, setFiltering] = useState(false);
  const exporting = useAction();
  useTitle('Socios');
  useListKeys(wide);

  const filters = new URLSearchParams();
  const status = money && STATUSES.find(([value]) => value === params.get('estado'))?.[0];
  const text = params.get('buscar')?.trim();
  if (text) filters.set('search', text);
  if (status) filters.set('status', status);
  if (params.get('categoria')) filters.set('categoryId', params.get('categoria')!);
  const query = filters.toString();
  const list = usePages<{ total: number; accounts: AccountRow[] }, AccountRow>({
    key: `${club.id}:${query}`, load: (paging, signal) => api(`/accounts?${query}${query && '&'}${paging}`, { signal }),
    items: (p) => p.accounts, next: (p, loaded) => (loaded < p.total ? `offset=${loaded}` : null),
  });
  const { page, rows, stale } = list;
  const first = rows[0]?.id;
  useEffect(() => {
    if (wide && !openId && first && !stale) navigate({ pathname: `/cuentas/${first}`, search: params.toString() }, { replace: true });
  }, [wide, openId, first, stale]); // eslint-disable-line react-hooks/exhaustive-deps -- solo al aparecer la primera fila
  const end = useNearEnd(list.hasMore, wide, list.more);
  const kept = new URLSearchParams(params);
  kept.delete('socio');
  const active = [status, params.get('categoria')].filter(Boolean).length;

  const fields = (
    <>
      <Field label="Tipo de socio">
        <select value={params.get('categoria') ?? ''} onChange={(e) => set({ categoria: e.target.value })}>
          <option value="">Todos</option>{categories.data?.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </Field>
      {money && <Field label="Estado">
        <select value={status || ''} onChange={(e) => set({ estado: e.target.value })}>
          <option value="">Todos</option>{STATUSES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </Field>}
    </>
  );
  const pane = (
    <>
      <header className="band slim">
        <div className="search-line">
          <label className="search"><SearchIcon /><span className="sr">Buscar por nombre, familia o DNI</span>
            <input type="search" placeholder="Nombre o DNI" autoComplete="off" enterKeyHint="search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <button type="button" className="open-filters" onClick={() => setFiltering(true)}><FilterIcon />Filtros{active > 0 && ` (${active})`}</button>
        </div>
      </header>
      {wide && <div className="filters-inline">{fields}</div>}
      <div className="list-head">
        <h1>Socios</h1>
        {page && page.total > 0 && <p role="status"><b className="num">{plural(page.total, 'familia', 'familias')}</b></p>}
        {can('members.edit') && <button type="button" className="link" onClick={() => setAdding(true)}>Agregar</button>}
        {money && page && page.total > 0 && <button type="button" className="link" disabled={exporting.busy} onClick={() => void exporting.run(async () =>
          saveFile(await (await raw(`/accounts/export.csv?${query}`)).blob(), 'socios.csv'))}>Bajar a Excel</button>}
        <Notice>{exporting.error}</Notice>
        {list.error && <Notice>{list.error} <button type="button" className="link" onClick={list.reload}>Reintentar</button></Notice>}
        {!page && !list.error && <Loading label="Buscando socios…" />}
        {page?.total === 0 && (query ? (
          <Empty title="Nadie coincide con esa búsqueda" actions={<button type="button" className="secondary" onClick={() => { setSearch(''); set({ buscar: '', estado: '', categoria: '' }); }}>Quitar filtros</button>}>
            Probá con otra parte del nombre o con el DNI sin puntos.
          </Empty>
        ) : (
          <Empty title="Todavía no hay socios" actions={can('members.edit') && <Link className="button" to="/importar">Importar planilla</Link>}>{can('members.edit') ? 'Si ya tienen un Excel, subilo como está.' : 'Los carga quien tiene permiso para editar el padrón.'}</Empty>
        ))}
      </div>
      <ol className={stale ? 'stale' : undefined} aria-busy={stale}>
        {rows.map((a) => (
          <li key={a.id} className="entry">
            <Link className="person" to={{ pathname: `/cuentas/${a.id}`, search: kept.toString() }} data-id={a.id} aria-current={a.id === openId ? 'true' : undefined}>
              <span>{a.name}</span>
              {!money ? <span /> : a.debtCents > 0 ? <Money cents={a.debtCents} /> : <span className="money">Al día</span>}
              <span>{a.peopleNames || 'Sin socios activos'}</span>
              <span>{!money ? '' : a.debtCents > 0 ? a.overdueCents > 0 ? 'vencido' : 'por vencer' : a.creditCents > 0 ? 'con saldo a favor' : ''}</span>
            </Link>
          </li>
        ))}
      </ol>
      {list.hasMore && <div className="more" ref={end}><button type="button" className="secondary" onClick={list.more}>Mostrar más, quedan {(page!.total - rows.length).toLocaleString('es-AR')}</button></div>}
      <p className="keys"><kbd>/</kbd> buscar <kbd>↑</kbd><kbd>↓</kbd> recorrer{can('payments.record') && <> <kbd>P</kbd> registrar pago</>}</p>
    </>
  );
  return (
    <ListContext.Provider value={{ base: '/cuentas', label: 'Socios', search: kept.toString(), changed: list.reload }}>
      <Split openId={openId} list={pane} empty="Elegí una familia de la lista para ver su libreta." />
      {adding && (
        <Dialog title="Agregar un socio" onClose={() => setAdding(false)}>
          {categories.data ? <NewAccount categories={categories.data.categories} saved={() => { setAdding(false); list.reload(); }} /> : categories.error ? <Notice>{categories.error}</Notice> : <Loading />}
        </Dialog>
      )}
      {filtering && (
        <Dialog title="Filtros" onClose={() => setFiltering(false)}>
          <div className="form">{fields}<button type="button" className="wide" onClick={() => setFiltering(false)}>{stale || !page ? 'Ver resultados' : `Ver ${plural(page.total, 'familia', 'familias')}`}</button></div>
        </Dialog>
      )}
    </ListContext.Provider>
  );
}
