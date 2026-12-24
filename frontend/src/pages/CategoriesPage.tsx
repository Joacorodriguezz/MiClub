import { useState, type FormEvent } from 'react';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { Field, Loaded, Money, Notice, Section } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { Category } from '../shared/types/api';
import { day, parsePesos, today } from '../shared/utils/format';
import { Confirm } from './AccountPage';

export function CategoriesPage() {
  const query = useClubQuery<{ categories: Category[] }>('/categories');
  return (
    <>
      <h1>Categorías y precios</h1>
      <p className="muted">Un aumento no cambia las cuotas ya emitidas. Se cobra el precio vigente al vencimiento del período.</p>
      <Loaded query={query}>
        {({ categories }) => (
          <ul className="list">
            {categories.map((c) => <CategoryItem key={c.id} category={c} saved={query.reload} />)}
          </ul>
        )}
      </Loaded>
      <Section title="Categoría nueva"><PriceForm path="/categories" label="Crear categoría" named saved={query.reload} /></Section>
    </>
  );
}

function CategoryItem({ category: c, saved }: { category: Category; saved: () => void }) {
  const { api } = useClub();
  const [open, setOpen] = useState(false);
  const { run, busy, error } = useAction();
  return (
    <li>
      <div className="row between">
        <div>
          <strong>{c.name}</strong>
          <small>{c.peopleCount} socios · {c.currentPriceCents === null ? 'Sin precio: falta cargarlo para emitir' : c.currentPriceCents === 0 ? 'Exenta' : <><Money cents={c.currentPriceCents} /> por mes</>}</small>
        </div>
        <div className="row">
          <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>Precio e historial</button>
          {c.peopleCount === 0 && <Confirm label="Dar de baja" question="Deja de ofrecerse para socios nuevos." disabled={busy}
            onConfirm={() => void run(async () => { await api(`/categories/${c.id}`, { method: 'DELETE' }); saved(); })} />}
        </div>
      </div>
      <Notice>{error}</Notice>
      {open && (
        <>
          <PriceForm path={`/categories/${c.id}/prices`} label="Guardar precio" saved={saved} />
          <ul className="plain">{c.prices.map((p) => <li key={p.id}>Desde {day(p.validFrom)}: <Money cents={p.amountCents} /></li>)}</ul>
        </>
      )}
    </li>
  );
}

function PriceForm({ path, label, named, saved }: { path: string; label: string; named?: boolean; saved: () => void }) {
  const { api } = useClub();
  const { run, busy, error, setError } = useAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    const amountCents = parsePesos(String(form.get('amount')));
    if (amountCents === null) return setError('Escribí el importe así: 15.000 o 15000,50');
    void run(async () => {
      await api(path, { method: 'POST', body: { name: form.get('name') ?? undefined, amountCents, validFrom: form.get('validFrom') } });
      element.reset();
      saved();
    });
  }
  return (
    <form className="inline" onSubmit={submit}>
      {named && <Field label="Nombre"><input name="name" required maxLength={80} /></Field>}
      <Field label="Precio mensual" hint="0 para una categoría exenta."><input name="amount" required inputMode="decimal" /></Field>
      <Field label="Vigente desde"><input name="validFrom" type="date" required defaultValue={today()} /></Field>
      <button disabled={busy}>{label}</button>
      <Notice>{error}</Notice>
    </form>
  );
}
