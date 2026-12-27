import type { FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Field, Notice } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import type { Category } from '../../shared/types/api';
import { useClub } from '../auth/AuthContext';
import { PersonFields, readPerson } from '../people/PersonFields';

export function NewAccount({ categories, saved }: { categories: Category[]; saved: () => void }) {
  const { api } = useClub();
  const navigate = useNavigate();
  const { run, busy, error } = useAction();
  if (categories.length === 0) {
    return (
      <>
        <p>Cada socio es de un tipo (activo, cadete, vitalicio), que define cuánto paga. Primero creá al menos uno.</p>
        <Link className="button" to="/categorias">Crear tipo de socio</Link>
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
      saved();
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
