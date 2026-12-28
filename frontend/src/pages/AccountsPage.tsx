import { useDeferredValue, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { useAccess } from '../features/permissions/AccessContext';
import { PersonFields, readPerson } from '../features/people/PersonFields';
import { Dialog } from '../shared/components/Dialog';
import { Empty, PageHeader } from '../shared/components/layout';
import { Field, Loaded, Loading, Money, Notice, Table } from '../shared/components/ui';
import { useAction, useKept } from '../shared/hooks/useQuery';
import type { AccountRow, Category } from '../shared/types/api';
import { saveFile } from '../shared/utils/download';

const PAGE = 50;
const STATUSES = [['', 'Todos'], ['IN_ARREARS', 'En mora'], ['WITH_DEBT', 'Con deuda'], ['UP_TO_DATE', 'Al día']] as const;

export function AccountsPage() {
  const { raw } = useClub();
  const { can } = useAccess();
  // «Ver padrón» no trae la plata: sin «Ver deudas y pagos» no hay columna de deuda, filtro por estado ni exportación.
  const money = can('finance.view');
  const edit = can('members.edit');
  const categories = useClubQuery<{ categories: Category[] }>('/categories');
  // Los filtros viven en la dirección: al volver de una cuenta, la lista está como la dejaste.
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('buscar') ?? '');
  const status = params.get('estado') ?? '';
  const categoryId = params.get('categoria') ?? '';
  const offset = Math.max(Number(params.get('desde')) || 0, 0);
  const [adding, setAdding] = useState(false);
  const { run, busy, error } = useAction();
  const filters = new URLSearchParams();
  if (search.trim()) filters.set('search', search.trim());
  if (status) filters.set('status', status);
  if (categoryId) filters.set('categoryId', categoryId);
  const path = useDeferredValue(`/accounts?${filters}&limit=${PAGE}&offset=${offset}`);
  const query = useKept(useClubQuery<{ total: number; accounts: AccountRow[] }>(path));
  const set = (name: string, value: string) => setParams((current) => {
    const next = new URLSearchParams(current);
    if (value) next.set(name, value); else next.delete(name);
    if (name !== 'desde') next.delete('desde');
    return next;
  }, { replace: true });
  const filtered = filters.size > 0;

  return (
    <>
      <PageHeader title="Socios" actions={edit ? <>
        <button type="button" onClick={() => setAdding(true)}>Agregar cuenta</button>
        <Link className="button secondary" to="/importar">Importar planilla</Link>
      </> : undefined}>
        <p>Cada cuenta es un socio o un grupo familiar que paga junto.</p>
      </PageHeader>
      {adding && (
        <Dialog title="Cuenta nueva" onClose={() => setAdding(false)}>
          {categories.data ? <NewAccount categories={categories.data.categories} /> : categories.error ? <Notice>{categories.error}</Notice> : <Loading />}
        </Dialog>
      )}
      {(filtered || query.data?.total !== 0) && <div className="filters">
        <Field label="Buscar"><input type="search" placeholder="Nombre, apellido o DNI" value={search} onChange={(e) => { setSearch(e.target.value); set('buscar', e.target.value); }} /></Field>
        <Field label="Categoría">
          <select value={categoryId} onChange={(e) => set('categoria', e.target.value)}>
            <option value="">Todas</option>
            {categories.data?.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        {money && <fieldset>
          <legend className="sr">Estado</legend>
          <div className="segments">
            {STATUSES.map(([value, label]) => (
              <label key={value}><input type="radio" name="status" checked={status === value} onChange={() => set('estado', value)} />{label}</label>
            ))}
          </div>
        </fieldset>}
      </div>}
      <Notice>{error}</Notice>
      <Loaded query={query}>
        {({ total, accounts }) => total === 0 ? filtered ? (
          <Empty title="Ninguna cuenta coincide" actions={<button type="button" className="secondary" onClick={() => { setSearch(''); setParams({}, { replace: true }); }}>Quitar filtros</button>}>
            Probá con otra parte del nombre o con el DNI sin puntos.
          </Empty>
        ) : (
          <Empty title="Todavía no hay socios" actions={<>
            {edit && <><Link className="button" to="/importar">Importar planilla</Link>
            <button type="button" className="secondary" onClick={() => setAdding(true)}>Agregar uno a mano</button></>}
          </>}>{edit ? 'Si ya tienen un Excel, subilo como está.' : 'Quien tiene permiso para editar el padrón puede cargarlos.'}</Empty>
        ) : (
          <div className={query.stale ? 'stale' : undefined} aria-busy={query.stale}>
            <div className="toolbar">
              <p className="muted" role="status">{total} {total === 1 ? 'cuenta' : 'cuentas'}</p>
              {money && <button type="button" className="link" disabled={busy}
                onClick={() => void run(async () => saveFile(await (await raw(`/accounts/export.csv?${filters}`)).blob(), 'cuentas.csv'))}>
                Exportar a Excel (CSV)
              </button>}
            </div>
            <Table caption="Cuentas" clickable head={money ? ['Cuenta', { label: 'Socios', wideOnly: true }, { label: 'Estado', wideOnly: true }, { label: 'Deuda', money: true }] : ['Cuenta', 'Socios']}>
              {accounts.map((a) => (
                <tr key={a.id}>
                  <th scope="row">
                    <Link to={`/cuentas/${a.id}`}>{a.name}</Link>
                    {money && <span className="narrow-only"><AccountStatus account={a} />{a.peopleCount > 1 && <small>{a.peopleCount} socios</small>}</span>}
                  </th>
                  <td className={money ? 'wide-only' : undefined}>{a.peopleCount}</td>
                  {money && <td className="wide-only"><AccountStatus account={a} /></td>}
                  {money && <td className="num">{a.debtCents > 0 ? <Money cents={a.debtCents} strong /> : <span className="muted">Sin deuda</span>}</td>}
                </tr>
              ))}
            </Table>
            {total > PAGE && (
              <div className="pager">
                <button type="button" className="secondary" disabled={offset === 0} onClick={() => set('desde', String(Math.max(offset - PAGE, 0) || ''))}>Anteriores</button>
                <span className="muted">{offset + 1} a {Math.min(offset + PAGE, total)}</span>
                <button type="button" className="secondary" disabled={offset + PAGE >= total} onClick={() => set('desde', String(offset + PAGE))}>Siguientes</button>
              </div>
            )}
          </div>
        )}
      </Loaded>
    </>
  );
}

function AccountStatus({ account }: { account: AccountRow }) {
  if (account.overdueCents > 0) return <span className="tag bad">En mora</span>;
  if (account.creditCents > 0) return <span className="tag ok">Saldo a favor</span>;
  return <span className="tag ok">Al día</span>;
}

function NewAccount({ categories }: { categories: Category[] }) {
  const { api } = useClub();
  const navigate = useNavigate();
  const { run, busy, error } = useAction();
  if (categories.length === 0) {
    return (
      <>
        <p>Cada socio pertenece a una categoría, que define cuánto paga. Primero creá al menos una.</p>
        <Link className="button" to="/categorias">Crear categoría</Link>
      </>
    );
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run(async () => {
      const { id } = await api<{ id: string }>('/accounts', {
        method: 'POST', body: { phone: form.get('phone'), email: form.get('email'), people: [readPerson(form)] },
      });
      navigate(`/cuentas/${id}`);
    });
  }
  return (
    <form className="form" onSubmit={submit}>
      <p className="muted">Cargá el titular. Si es un grupo familiar, después sumás al resto en la misma cuenta.</p>
      <PersonFields categories={categories} />
      <div className="grid">
        <Field label="Teléfono" hint="Con código de área, para WhatsApp."><input name="phone" type="tel" maxLength={50} /></Field>
        <Field label="Email (opcional)"><input name="email" type="email" maxLength={200} /></Field>
      </div>
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy}>{busy ? 'Guardando…' : 'Guardar cuenta'}</button></div>
    </form>
  );
}
