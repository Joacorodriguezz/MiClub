import { useDeferredValue, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { PersonFields, readPerson } from '../features/people/PersonFields';
import { Field, Loaded, Money, Notice, Section, Table } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { AccountRow, Category } from '../shared/types/api';
import { saveFile } from '../shared/utils/download';

const PAGE = 50;

export function AccountsPage() {
  const { raw } = useClub();
  const categories = useClubQuery<{ categories: Category[] }>('/categories');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [offset, setOffset] = useState(0);
  const [adding, setAdding] = useState(false);
  const { run, busy, error } = useAction();
  const filters = new URLSearchParams();
  if (search.trim()) filters.set('search', search.trim());
  if (status) filters.set('status', status);
  if (categoryId) filters.set('categoryId', categoryId);
  const path = useDeferredValue(`/accounts?${filters}&limit=${PAGE}&offset=${offset}`);
  const query = useClubQuery<{ total: number; accounts: AccountRow[] }>(path);
  const filter = (set: (value: string) => void) => (e: { target: { value: string } }) => {
    set(e.target.value);
    setOffset(0);
  };

  return (
    <>
      <header className="title">
        <h1>Socios</h1>
        <div className="row">
          <button type="button" onClick={() => setAdding(!adding)} aria-expanded={adding}>Agregar cuenta</button>
          <Link className="button secondary" to="/importar">Importar planilla</Link>
        </div>
      </header>
      {adding && categories.data && <NewAccount categories={categories.data.categories} />}
      <div className="filters">
        <Field label="Buscar"><input type="search" placeholder="Nombre, apellido o DNI" value={search} onChange={filter(setSearch)} /></Field>
        <Field label="Estado">
          <select value={status} onChange={filter(setStatus)}>
            <option value="">Todos</option><option value="IN_ARREARS">En mora</option>
            <option value="WITH_DEBT">Con deuda</option><option value="UP_TO_DATE">Al día</option>
          </select>
        </Field>
        <Field label="Categoría">
          <select value={categoryId} onChange={filter(setCategoryId)}>
            <option value="">Todas</option>
            {categories.data?.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
      </div>
      <Notice>{error}</Notice>
      <Loaded query={query}>
        {({ total, accounts }) => total === 0 ? <p className="empty">No hay cuentas con esos filtros.</p> : (
          <>
            <p className="row between">
              <span className="muted">{total} cuentas</span>
              <button type="button" className="link" disabled={busy}
                onClick={() => void run(async () => saveFile(await (await raw(`/accounts/export.csv?${filters}`)).blob(), 'cuentas.csv'))}>
                Exportar a Excel (CSV)
              </button>
            </p>
            <Table caption="Cuentas" head={['Cuenta', 'Socios', 'Estado', { label: 'Deuda', money: true }]}>
              {accounts.map((a) => (
                <tr key={a.id}>
                  <th scope="row"><Link to={`/cuentas/${a.id}`}>{a.name}</Link></th>
                  <td>{a.peopleCount}</td>
                  <td><AccountStatus account={a} /></td>
                  <td className="num"><Money cents={a.debtCents} /></td>
                </tr>
              ))}
            </Table>
            {total > PAGE && (
              <p className="row">
                <button type="button" className="secondary" disabled={offset === 0} onClick={() => setOffset(offset - PAGE)}>Anteriores</button>
                <span className="muted">{offset + 1} a {Math.min(offset + PAGE, total)}</span>
                <button type="button" className="secondary" disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>Siguientes</button>
              </p>
            )}
          </>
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
  if (categories.length === 0) return <Notice kind="info">Primero <Link to="/categorias">creá una categoría</Link> con su precio.</Notice>;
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
    <Section title="Cuenta nueva">
      <form className="card form" onSubmit={submit}>
        <p className="muted">Cargá el titular. Si es un grupo familiar, después sumás al resto en la misma cuenta.</p>
        <PersonFields categories={categories} />
        <div className="grid">
          <Field label="Teléfono"><input name="phone" type="tel" maxLength={50} /></Field>
          <Field label="Email"><input name="email" type="email" maxLength={200} /></Field>
        </div>
        <Notice>{error}</Notice>
        <button disabled={busy}>Guardar cuenta</button>
      </form>
    </Section>
  );
}
