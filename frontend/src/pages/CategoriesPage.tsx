import { useState, type FormEvent } from 'react';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { useAccess } from '../features/permissions/AccessContext';
import { Confirm, Dialog } from '../shared/components/Dialog';
import { Done, Empty, PageHeader } from '../shared/components/layout';
import { Field, Loaded, Money, Notice } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { Category } from '../shared/types/api';
import { day, parsePesos, today } from '../shared/utils/format';

export function CategoriesPage() {
  const query = useClubQuery<{ categories: Category[] }>('/categories');
  const { can } = useAccess();
  const manage = can('pricing.manage');
  const [adding, setAdding] = useState(false);
  const [done, setDone] = useState('');
  const add = () => { setDone(''); setAdding(true); };
  return (
    <>
      <PageHeader title="Tipos de socio" back={{ to: '/club', label: 'El club' }} actions={manage && <button type="button" onClick={add}>Agregar tipo de socio</button>}>
        <p>Cuánto paga cada uno de cuota social. Cada cuota usa el precio vigente el día que vence. Un aumento no cambia las que ya emitiste.</p>
      </PageHeader>
      <Done>{done}</Done>
      <Loaded query={query}>
        {({ categories }) => categories.length === 0 ? (
          <Empty title="Todavía no hay tipos de socio" actions={manage && <button type="button" className="secondary" onClick={add}>Agregar la primera</button>}>
            Por ejemplo: Activo, Cadete, Vitalicio. Si importás la planilla, se crean solas y después les ponés precio.
          </Empty>
        ) : (
          <ul className="rows">
            {categories.map((c) => <CategoryItem key={c.id} category={c} manage={manage} saved={(text) => { setDone(text); query.reload(); }} />)}
          </ul>
        )}
      </Loaded>
      {adding && (
        <Dialog title="Tipo de socio nuevo" onClose={() => setAdding(false)}>
          <PriceForm path="/categories" label="Crear tipo de socio" named saved={() => { setAdding(false); setDone('Tipo de socio creado.'); query.reload(); }} />
        </Dialog>
      )}
    </>
  );
}

function CategoryItem({ category: c, manage, saved }: { category: Category; manage: boolean; saved: (text: string) => void }) {
  const { api } = useClub();
  const [open, setOpen] = useState(false);
  const { run, busy, error } = useAction();
  const missing = c.currentPriceCents === null;
  return (
    <li>
      <div className="line">
        <div><strong>{c.name}</strong><small>{c.peopleCount} {c.peopleCount === 1 ? 'socio' : 'socios'}</small></div>
        <div>
          {missing ? <span className="tag wait">Falta el precio</span> : c.currentPriceCents === 0 ? <span className="tag">No paga cuota</span>
            : <><Money cents={c.currentPriceCents!} strong /> <span className="muted">por mes</span></>}
        </div>
        <div className="row">
          {manage && c.peopleCount === 0 && <Confirm label="Dar de baja" title={`Dar de baja «${c.name}»`} question="Deja de ofrecerse para socios nuevos." disabled={busy}
            onConfirm={() => void run(async () => { await api(`/categories/${c.id}`, { method: 'DELETE' }); saved(`Se dio de baja el tipo de socio ${c.name}.`); })} />}
          <button type="button" className={manage && missing ? undefined : 'secondary'} onClick={() => setOpen(true)}>{!manage ? 'Ver historial' : missing ? 'Poner precio' : 'Cambiar precio'}</button>
        </div>
      </div>
      <Notice>{error}</Notice>
      {open && (
        <Dialog title={`Precio de ${c.name}`} onClose={() => setOpen(false)}>
          {manage && <PriceForm path={`/categories/${c.id}/prices`} label="Guardar precio" saved={() => { setOpen(false); saved(`Precio de ${c.name} guardado.`); }} />}
          {!manage && c.prices.length === 0 && <p>Todavía no tiene precio.</p>}
          {c.prices.length > 0 && (
            <>
              <h3 style={{ marginTop: 'var(--e5)' }}>Historial</h3>
              <dl className="sum history">{c.prices.map((p) => <div key={p.id}><dt>Desde el {day(p.validFrom)}</dt><dd><Money cents={p.amountCents} /></dd></div>)}</dl>
            </>
          )}
        </Dialog>
      )}
    </li>
  );
}

function PriceForm({ path, label, named, saved }: { path: string; label: string; named?: boolean; saved: () => void }) {
  const { api } = useClub();
  const { run, busy, error, setError } = useAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const amountCents = parsePesos(String(form.get('amount')));
    if (amountCents === null) return setError('Escribí el importe así: 15.000 o 15000,50');
    void run(async () => {
      await api(path, { method: 'POST', body: { name: form.get('name') ?? undefined, amountCents, validFrom: form.get('validFrom') } });
      saved();
    });
  }
  return (
    <form className="form" onSubmit={submit}>
      {named && <Field label="Nombre"><input name="name" required maxLength={80} /></Field>}
      <Field label="Precio por mes" hint="Poné 0 si no paga."><input name="amount" className="amount" required inputMode="decimal" autoComplete="off" /></Field>
      <Field label="Vigente desde"><input name="validFrom" type="date" required defaultValue={today()} /></Field>
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy}>{label}</button></div>
    </form>
  );
}
