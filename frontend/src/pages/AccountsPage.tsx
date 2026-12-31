import { useState } from 'react';
import { Link, useMatch } from 'react-router-dom';
import { ListContext } from '../features/accounts/ListContext';
import { NewAccount } from '../features/accounts/NewAccount';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { shortName } from '../features/debtors/debtors';
import { Needs, useAccess } from '../features/permissions/AccessContext';
import { Dialog } from '../shared/components/Dialog';
import { Empty, PageHeader } from '../shared/components/layout';
import { Chips, SearchBar } from '../shared/components/lists';
import { Split } from '../shared/components/Split';
import { Field, Loading, Money, Notice } from '../shared/components/ui';
import { useFilters, useListKeys, useNearEnd } from '../shared/hooks/useList';
import { usePages } from '../shared/hooks/usePages';
import { useAction } from '../shared/hooks/useQuery';
import type { AccountRow, Category, DniConflicts, MissingDni } from '../shared/types/api';
import { saveFile } from '../shared/utils/download';
import { pesos, plural } from '../shared/utils/format';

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
  const openId = useMatch('/cuentas/:id')?.params.id ?? null;
  const categories = useClubQuery<{ categories: Category[] }>('/categories');
  const [adding, setAdding] = useState(false);
  const [filtering, setFiltering] = useState(false);
  const exporting = useAction();
  const missing = useClubQuery<MissingDni>('/people/missing-dni').data?.total ?? 0;
  const repeated = useClubQuery<DniConflicts>('/people/dni-conflicts').data?.groups ?? [];
  const dni = missing + repeated.reduce((sum, g) => sum + g.people.length, 0);
  useListKeys();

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
  const end = useNearEnd(list.hasMore, list.more);
  const kept = params.toString();
  const type = categories.data?.categories.find((c) => c.id === params.get('categoria'))?.name;
  const chips = [
    ...(type ? [{ text: type, remove: () => set({ categoria: '' }) }] : []),
    ...(status ? [{ text: STATUSES.find(([value]) => value === status)![1], remove: () => set({ estado: '' }) }] : []),
  ];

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
  return (
    <ListContext.Provider value={{ base: '/cuentas', label: 'Socios', search: kept, changed: list.reload }}>
      <Split openId={openId}>
        <PageHeader title="Socios" actions={<>
          {can('members.edit') && <button type="button" onClick={() => setAdding(true)}>Agregar socio</button>}
          {money && page && page.total > 0 && <button type="button" className="secondary" disabled={exporting.busy} onClick={() => void exporting.run(async () =>
            saveFile(await (await raw(`/accounts/export.csv?${query}`)).blob(), 'socios.csv'))}>Exportar</button>}
        </>}>
          {page && page.total > 0 && <p role="status">{plural(page.total, 'familia', 'familias')}</p>}
          {page && page.total > 0 && dni > 0 && <p><Link className="tap" to="/socios/dni">Revisar el DNI de {plural(dni, 'socio', 'socios')}</Link></p>}
        </PageHeader>
        <SearchBar value={search} onChange={setSearch} onFilters={() => setFiltering(true)}><Chips chips={chips} /></SearchBar>
        <Notice>{exporting.error}</Notice>
        {list.error && <Notice>{list.error} <button type="button" className="link" onClick={list.reload}>Reintentar</button></Notice>}
        {!page && !list.error && <Loading label="Buscando socios…" />}
        {page?.total === 0 && (query ? (
          <Empty title="Nadie coincide con esa búsqueda" actions={<button type="button" className="secondary" onClick={() => { setSearch(''); set({ buscar: '', estado: '', categoria: '' }); }}>Quitar filtros</button>}>
            Probá con otra parte del nombre o con el DNI sin puntos.
          </Empty>
        ) : (
          <Empty title="Todavía no hay socios" actions={can('members.edit') && <Link className="button secondary" to="/importar">Importar planilla</Link>}>{can('members.edit') ? 'Si ya tienen un Excel, subilo como está.' : 'Los carga quien tiene permiso para editar el padrón.'}</Empty>
        ))}
        {page !== null && page.total > 0 && (
          <table className={stale ? 'stack stale' : 'stack'} aria-busy={stale}>
            <thead><tr><th scope="col">Familia</th><th scope="col" className="num">Socios</th>{money && <><th scope="col">Estado</th><th scope="col" className="num">Debe</th></>}</tr></thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id} className="row-link entry">
                  <th scope="row" className="name"><Link className="open" to={{ pathname: `/cuentas/${a.id}`, search: kept }} data-id={a.id}>{shortName(a.name)}</Link><small>{a.people.map((p) => `${p.firstName} ${p.dni ?? '(falta el DNI)'}`).join(', ') || 'Sin socios activos'}</small></th>
                  <td className="num off-phone">{a.peopleCount}</td>
                  {money && <>
                    <td className="under">{a.overdueCents > 0 ? 'Con cuotas vencidas' : a.debtCents > 0 ? 'Todavía no venció' : a.creditCents > 0 ? `Al día, con ${pesos(a.creditCents)} adelantados` : 'Al día'}</td>
                    <td className="num main">{a.debtCents > 0 && <Money cents={a.debtCents} strong />}</td>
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
