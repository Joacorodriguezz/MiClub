import { useState, type FormEvent } from 'react';
import { useClub, useClubQuery } from '../auth/AuthContext';
import { Confirm } from '../../shared/components/Dialog';
import { Field, Loaded, Notice } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import type { InvitationCreated } from '../../shared/types/api';
import { day } from '../../shared/utils/format';
import { InviteLink } from './InviteLink';

export interface Access {
  links: { id: string; relation: string; createdAt: string; email: string | null }[];
  invitations: { id: string; invitedEmail: string; relation: string; expiresAt: string }[];
}
const RELATIONS = { TITULAR: 'Es el titular', FAMILIAR: 'Es familiar', TUTOR: 'Es tutor o responsable' } as const;

/** Quién puede ver las cuotas de este socio desde su propia cuenta. El vínculo sale solo de una invitación. */
export function PersonAccess({ personId, changed }: { personId: string; changed?: () => void }) {
  const { api } = useClub();
  const access = useClubQuery<Access>(`/people/${personId}/access`);
  const query = { ...access, reload: () => { access.reload(); changed?.(); } };
  const { run, busy, error } = useAction();
  const [created, setCreated] = useState<InvitationCreated | null>(null);
  const [shown, setShown] = useState<string | null>(null);

  function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = Object.fromEntries(new FormData(form));
    void run(async () => {
      setCreated(await api<InvitationCreated>(`/people/${personId}/invitations`, { method: 'POST', body }));
      form.reset();
      query.reload();
    });
  }

  return (
    <div className="form">
      <Loaded query={query}>
        {({ links, invitations }) => (
          <>
            <ul className="rows">
              {links.map((l) => (
                <li key={l.id} className="line">
                  <span>{l.email ?? 'Cuenta vinculada'} <span className="tag ok">Tiene acceso</span></span>
                  <Confirm label="Quitar acceso" title="Quitar acceso" question="Deja de ver las cuotas de este socio en el momento. Puede volver a recibir una invitación." disabled={busy}
                    onConfirm={() => void run(async () => { await api(`/person-links/${l.id}`, { method: 'DELETE' }); query.reload(); })} />
                </li>
              ))}
              {invitations.map((i) => (
                <li key={i.id} className="line">
                  <span>{i.invitedEmail} <span className="tag wait">Invitación pendiente</span><small>Vence el {day(i.expiresAt)}</small></span>
                  <span className="row">
                    <button type="button" className="link" onClick={() => setShown(shown === i.id ? null : i.id)}>Ver link</button>
                    <button type="button" className="link" disabled={busy}
                      onClick={() => void run(async () => { await api(`/person-invitations/${i.id}`, { method: 'DELETE' }); query.reload(); })}>Cancelar</button>
                  </span>
                </li>
              ))}
            </ul>
            {shown && <LinkOf path={`/person-invitations/${shown}/link`} />}
          </>
        )}
      </Loaded>
      <form className="form" onSubmit={invite}>
        <Field label="Email de quien va a ver las cuotas" hint="Recibe un link para elegir su contraseña. Sin ese link no hay acceso.">
          <input name="email" type="email" required />
        </Field>
        <Field label="Relación">
          <select name="relation" defaultValue="TITULAR">
            {Object.entries(RELATIONS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </Field>
        <Notice>{error}</Notice>
        <button className="secondary" disabled={busy}>Invitar</button>
      </form>
      {created?.link && <InviteLink link={created.link} />}
      {created && !created.link && <Notice kind="ok">Invitación enviada a {created.email}.</Notice>}
    </div>
  );
}

/** Link ya creado: solo lo devuelve la API a quien lo creó. */
export function LinkOf({ path }: { path: string }) {
  const query = useClubQuery<{ link: string }>(path);
  return <Loaded query={query}>{({ link }) => <InviteLink link={link} />}</Loaded>;
}
