import { Field, Loaded, Notice } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import type { Category, PersonDetail } from '../../shared/types/api';
import { useClub, useClubQuery } from '../auth/AuthContext';
import { PersonFields, readPerson } from './PersonFields';

/** Datos de la persona y, en el mismo formulario, cómo contactarla. El contacto es el de su cuenta. */
export function PersonEdit({ person: p, saved }: { person: PersonDetail; saved: (message: string) => void }) {
  const { api } = useClub();
  const categories = useClubQuery<{ categories: Category[] }>('/categories');
  const { run, busy, error } = useAction();
  return (
    <Loaded query={categories}>
      {(c) => (
        <form className="form" onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const contact = { phone: String(form.get('phone')).trim(), email: String(form.get('email')).trim() };
          void run(async () => {
            await api(`/people/${p.id}`, { method: 'PATCH', body: readPerson(form) });
            if (contact.phone !== (p.phone ?? '') || contact.email !== (p.email ?? '')) await api(`/accounts/${p.accountId}`, { method: 'PATCH', body: contact });
            saved('Se guardaron los datos.');
          });
        }}>
          <PersonFields categories={c.categories} person={p} />
          <div className="grid">
            <Field label="Teléfono" hint={p.sharesWith.length > 0 ? 'Es el de la cuenta que comparten.' : 'Con código de área, para WhatsApp.'}><input name="phone" type="tel" maxLength={50} defaultValue={p.phone ?? ''} /></Field>
            <Field label="Email"><input name="email" type="email" maxLength={200} defaultValue={p.email ?? ''} /></Field>
          </div>
          <Notice>{error}</Notice>
          <div className="dialog-actions"><button disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button></div>
        </form>
      )}
    </Loaded>
  );
}
