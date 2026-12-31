import { useDeferredValue, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Field, Notice } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import type { Category, PersonRow } from '../../shared/types/api';
import { useClub, useClubQuery } from '../auth/AuthContext';
import { dniText } from './person';
import { PersonFields, readPerson } from './PersonFields';

/** Alta de un socio. Lo común es que tenga su propia cuenta; compartir la de otro es opcional. */
export function NewPerson({ categories, saved }: { categories: Category[]; saved: () => void }) {
  const { api } = useClub();
  const navigate = useNavigate();
  const { run, busy, error } = useAction();
  const [partner, setPartner] = useState<PersonRow | null>(null);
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
      const person = readPerson(form);
      const { id } = partner
        ? await api<{ id: string }>(`/accounts/${partner.accountId}/people`, { method: 'POST', body: person })
        : await api<{ id: string }>('/accounts', { method: 'POST', body: { phone: form.get('phone'), email: form.get('email'), people: [person] } });
      saved();
      navigate(partner ? `/socios/${id}` : `/cuentas/${id}`);
    });
  }
  return (
    <form className="form" onSubmit={submit}>
      <PersonFields categories={categories} />
      {!partner && (
        <div className="grid">
          <Field label="Teléfono" hint="Con código de área, para WhatsApp."><input name="phone" type="tel" maxLength={50} /></Field>
          <Field label="Email (opcional)"><input name="email" type="email" maxLength={200} /></Field>
        </div>
      )}
      {partner ? (
        <p>Comparte la cuenta con <b>{partner.firstName} {partner.lastName}</b>: se cobra y se avisa todo junto. <button type="button" className="link" onClick={() => setPartner(null)}>Quitar</button></p>
      ) : (
        <details>
          <summary>Compartir la cuenta con otro socio (opcional)</summary>
          <Partner choose={setPartner} />
        </details>
      )}
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy}>{busy ? 'Guardando…' : 'Guardar socio'}</button></div>
    </form>
  );
}

function Partner({ choose }: { choose: (person: PersonRow) => void }) {
  const [text, setText] = useState('');
  const search = useDeferredValue(text.trim());
  const query = useClubQuery<{ people: PersonRow[] }>(search.length >= 2 ? `/people?limit=6&search=${encodeURIComponent(search)}` : null);
  return (
    <>
      <Field label="Con quién la comparte" hint="Por ejemplo, un hermano: la deuda y los pagos quedan juntos.">
        {/* Enter busca, no guarda el alta a medio completar. */}
        <input type="search" autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />
      </Field>
      <Notice>{query.error}</Notice>
      {search.length >= 2 && query.data && (query.data.people.length === 0 ? <p role="status">Nadie coincide con esa búsqueda.</p> : (
        <div className="results">
          {query.data.people.map((p) => <button key={p.id} type="button" className="secondary" onClick={() => choose(p)}>{p.lastName}, {p.firstName}{p.dni && ` (${dniText(p.dni)})`}</button>)}
        </div>
      ))}
    </>
  );
}
