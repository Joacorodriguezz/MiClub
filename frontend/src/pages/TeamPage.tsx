import { useState } from 'react';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { InviteLink } from '../features/invitations/InviteLink';
import { LinkOf } from '../features/invitations/PersonAccess';
import { roleLabel } from '../features/organizations/roles';
import { useAccess } from '../features/permissions/AccessContext';
import { CatalogLoaded, PermissionPicker, useCatalog } from '../features/permissions/PermissionPicker';
import { sameSet } from '../features/permissions/permissions';
import { MemberSquads } from '../features/squads/MemberSquads';
import { Confirm, Dialog } from '../shared/components/Dialog';
import { PageHeader, SETTINGS } from '../shared/components/layout';
import { Field, Loaded, Notice, Section, Table } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { Invitation, InvitationCreated, Role } from '../shared/types/api';
import { day } from '../shared/utils/format';

/** Quiénes administran y con qué permisos. Solo el dueño los cambia; el resto ve los suyos. */
export function TeamPage() {
  const { role, permissions } = useAccess();
  return (
    <>
      <PageHeader title={role === 'OWNER' ? 'Equipo y permisos' : 'Tus permisos'} back={SETTINGS} />
      <div className="section">{role === 'OWNER' ? <Members /> : <MyPermissions permissions={permissions} />}</div>
    </>
  );
}

function StaffInvitations({ catalog }: { catalog: ReturnType<typeof useCatalog> }) {
  const { api } = useClub();
  const query = useClubQuery<{ invitations: Invitation[] }>('/members/invitations');
  const [permissions, setPermissions] = useState<string[]>([]);
  const { run, busy, error } = useAction();
  const [created, setCreated] = useState<InvitationCreated | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  return (
    <Section title="Invitaciones" actions={<button type="button" onClick={() => { setCreated(null); setInviting(true); }}>Invitar a alguien</button>}>
      {inviting && <Dialog title="Invitar a alguien" onClose={() => setInviting(false)}><form className="form" onSubmit={(event) => {
        event.preventDefault();
        const email = String(new FormData(event.currentTarget).get('email'));
        void run(async () => {
          setCreated(await api<InvitationCreated>('/members/invitations', { method: 'POST', body: { email, permissions } }));
          setInviting(false);
          setPermissions([]);
          query.reload();
        });
      }}>
        <Field label="Email" hint="Recibe un link para crear su contraseña. Entra con lo que tildes abajo."><input name="email" type="email" required /></Field>
        <CatalogLoaded query={catalog}>{(c) => <PermissionPicker name="invite-permissions" catalog={c} value={permissions} onChange={setPermissions} disabled={busy} />}</CatalogLoaded>
        {permissions.length === 0 && <Notice kind="info">Sin permisos, la persona entra pero no puede hacer nada hasta que se los des.</Notice>}
        {permissions.includes('squad.view') && <Notice kind="info">Cuando acepte, elegí sus categorías con el botón Planteles. Hasta entonces no ve a ningún jugador.</Notice>}
        <Notice>{error}</Notice>
        <div className="dialog-actions"><button disabled={busy}>Invitar</button></div>
      </form></Dialog>}
      {!inviting && <Notice>{error}</Notice>}
      {created?.link && <InviteLink link={created.link} />}
      {created && !created.link && <Notice kind="ok">Invitación enviada a {created.email}.</Notice>}
      <Loaded query={query}>
        {({ invitations }) => invitations.length > 0 ? (
          <Table stack caption="Invitaciones pendientes" head={['Email', { label: 'Permisos', money: true }, 'Vence', '']}>
            {invitations.map((i) => (
              <tr key={i.id}>
                <th scope="row" className="name full">{i.email}</th>
                <td className="num under full">{i.permissions?.length ?? 0}<span className="unit"> {i.permissions?.length === 1 ? 'permiso' : 'permisos'}</span></td>
                <td className="under full"><span className="unit">Vence el </span>{day(i.expiresAt)}</td>
                <td className="act">
                  <button type="button" className="link" onClick={() => setShown(shown === i.id ? null : i.id)}>Ver link</button>
                  <button type="button" className="link" disabled={busy} onClick={() => void run(async () => { await api(`/members/invitations/${i.id}`, { method: 'DELETE' }); query.reload(); })}>Cancelar</button>
                </td>
              </tr>
            ))}
          </Table>
        ) : <p>No hay invitaciones pendientes.</p>}
      </Loaded>
      {shown && <LinkOf path={`/members/invitations/${shown}/link`} />}
    </Section>
  );
}

interface TeamMember { id: string; email: string; role: Role; self: boolean; permissions: string[] }

function Members() {
  const { api } = useClub();
  const query = useClubQuery<{ members: TeamMember[] }>('/members');
  const catalog = useCatalog();
  const { run, busy, error } = useAction();
  const [editing, setEditing] = useState<TeamMember | null>(null);
  const [assigning, setAssigning] = useState<TeamMember | null>(null);
  const [done, setDone] = useState('');
  return (
    <>
    <Section title="Quiénes administran">
      <Loaded query={query}>
        {({ members }) => (
          <Table stack caption="Equipo" head={['Email', 'Rol', 'Permisos', '']}>
            {members.map((m) => (
              <tr key={m.id}>
                <th scope="row" className="name full">{m.email}</th>
                <td className="under full">{roleLabel(m.role)}</td>
                <td className="under full">{m.role === 'OWNER' ? 'Todos' : `${m.permissions.length} de ${catalog.data?.permissions.length ?? '…'}`}<span className="unit">{m.role === 'OWNER' ? ' los permisos' : ' permisos'}</span></td>
                <td className="act">{m.role !== 'OWNER' && (
                  <>
                    <button type="button" className="link" onClick={() => { setDone(''); setEditing(m); }}>Permisos</button>
                    {m.permissions.includes('squad.view') && <button type="button" className="link" onClick={() => { setDone(''); setAssigning(m); }}>Planteles</button>}
                    <Confirm label="Quitar" title={`Quitar a ${m.email}`} question="Pierde el acceso en el momento. Lo que hizo queda en la actividad." disabled={busy}
                      onConfirm={() => void run(async () => { await api(`/members/${m.id}`, { method: 'DELETE' }); query.reload(); })} />
                  </>
                )}</td>
              </tr>
            ))}
          </Table>
        )}
      </Loaded>
      <Notice kind="ok">{done}</Notice>
      {editing && (
        <Dialog title={`Permisos de ${editing.email}`} onClose={() => setEditing(null)}>
          <CatalogLoaded query={catalog}>
            {(c) => <EditPermissions member={editing} catalog={c} saved={(permissions) => {
              setEditing(null);
              setDone(`Se guardaron los permisos de ${editing.email}. Rigen desde ahora.`);
              query.reload();
              // Recién se volvió DT: sin planteles no ve a nadie, así que se eligen a continuación.
              if (permissions.includes('squad.view') && !editing.permissions.includes('squad.view')) setAssigning(editing);
            }} />}
          </CatalogLoaded>
        </Dialog>
      )}
      {assigning && (
        <Dialog title={`Planteles de ${assigning.email}`} onClose={() => setAssigning(null)}>
          <MemberSquads memberId={assigning.id} saved={() => { setAssigning(null); setDone(`Se guardaron los planteles de ${assigning.email}. Rigen desde ahora.`); }} />
        </Dialog>
      )}
      <Notice>{error}</Notice>
    </Section>
    <StaffInvitations catalog={catalog} />
    </>
  );
}

function EditPermissions({ member, catalog, saved }: { member: TeamMember; catalog: NonNullable<ReturnType<typeof useCatalog>['data']>; saved: (permissions: string[]) => void }) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  const [value, setValue] = useState(member.permissions);
  return (
    <form className="form" onSubmit={(event) => {
      event.preventDefault();
      void run(async () => { await api(`/members/${member.id}/permissions`, { method: 'PUT', body: { permissions: value } }); saved(value); });
    }}>
      <PermissionPicker name="permissions" catalog={catalog} value={value} onChange={setValue} disabled={busy} />
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy || sameSet(value, member.permissions)}>Guardar permisos</button></div>
    </form>
  );
}

/** Lo que ve alguien que no es el dueño: qué puede hacer y qué le falta. */
function MyPermissions({ permissions }: { permissions: string[] }) {
  const { label } = useAccess();
  return (
    <>
        {permissions.length === 0 ? <p>Todavía no tenés permisos. Pedíselos al dueño del club.</p> : (
          <ul className="rows">{permissions.map((p) => <li key={p}>{label(p)}</li>)}</ul>
        )}
        <p>Los permisos los asigna el dueño del club.</p>
    </>
  );
}
