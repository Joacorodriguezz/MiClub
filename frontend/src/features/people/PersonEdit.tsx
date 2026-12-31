import { Field, Loaded, Notice } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import type { Category, PersonDetail } from '../../shared/types/api';
import { useClub, useClubQuery } from '../auth/AuthContext';
import { PersonFields, readPerson } from './PersonFields';
import { contactValue } from './person';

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
          const own = {
            emergencyName: String(form.get('emergencyName') ?? '').trim(), emergencyRelation: String(form.get('emergencyRelation') ?? '').trim(),
            emergencyPhone: String(form.get('emergencyPhone') ?? '').trim(),
            ...(p.sharesWith.length > 0 ? {
              phone: String(form.get('ownPhone') ?? '').trim(), email: String(form.get('ownEmail') ?? '').trim(),
            } : {
              // Se ve uno solo: si lo borran, el propio que había quedado guardado no puede reaparecer.
              ...(contact.phone ? {} : { phone: '' }), ...(contact.email ? {} : { email: '' }),
            }),
          };
          void run(async () => {
            await api(`/people/${p.id}`, { method: 'PATCH', body: { ...readPerson(form), ...own } });
            // Siempre en la cuenta, también si lo que se veía era el propio: de ahí sale el teléfono de los avisos de pago.
            if (contact.phone !== (p.phone ?? '') || contact.email !== (p.email ?? '')) await api(`/accounts/${p.accountId}`, { method: 'PATCH', body: contact });
            saved('Se guardaron los datos.');
          });
        }}>
          <PersonFields categories={c.categories} person={p} />
          <div className="grid">
            <Field label="Teléfono" hint={p.sharesWith.length > 0 ? 'Es el de la cuenta que comparten.' : 'Con código de área, para WhatsApp.'}><input name="phone" type="tel" maxLength={50} defaultValue={contactValue(p.phone, p.ownPhone, p.sharesWith.length === 0) ?? ''} /></Field>
            <Field label="Email"><input name="email" type="email" maxLength={200} defaultValue={contactValue(p.email, p.ownEmail, p.sharesWith.length === 0) ?? ''} /></Field>
          </div>
          {p.sharesWith.length > 0 && <>
            <h2>Contacto propio</h2>
            <div className="grid">
              <Field label="Teléfono propio"><input name="ownPhone" type="tel" maxLength={50} defaultValue={p.ownPhone ?? ''} /></Field>
              <Field label="Email propio"><input name="ownEmail" type="email" maxLength={200} defaultValue={p.ownEmail ?? ''} /></Field>
            </div>
          </>}
          <h2>Contacto de emergencia</h2>
          <div className="grid">
            <Field label="Nombre"><input name="emergencyName" maxLength={120} defaultValue={p.emergencyName ?? ''} /></Field>
            <Field label="Vínculo"><input name="emergencyRelation" maxLength={80} defaultValue={p.emergencyRelation ?? ''} /></Field>
            <Field label="Teléfono"><input name="emergencyPhone" type="tel" maxLength={50} defaultValue={p.emergencyPhone ?? ''} /></Field>
          </div>
          <Notice>{error}</Notice>
          <div className="dialog-actions"><button disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button></div>
        </form>
      )}
    </Loaded>
  );
}
