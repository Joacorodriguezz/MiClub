import { useState, type ReactNode } from 'react';
import { Dialog } from '../../shared/components/Dialog';
import { Menu } from '../../shared/components/Menu';
import { Loading, Notice, Section } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import type { Account, Category, Person } from '../../shared/types/api';
import { day } from '../../shared/utils/format';
import { useClub, useClubQuery } from '../auth/AuthContext';
import { PersonAccess } from '../invitations/PersonAccess';
import { PersonFields, readPerson } from '../people/PersonFields';
import { useAccess } from '../permissions/AccessContext';
import { PersonSports } from '../sports/PersonSports';

const PERSON_STATUS = { ACTIVE: 'Activo', SUSPENDED: 'Suspendido', INACTIVE: 'Baja' };

export function People({ account, saved }: { account: Account; saved: (message?: ReactNode) => void }) {
  const { api } = useClub();
  const { can } = useAccess();
  const categories = useClubQuery<{ categories: Category[] }>(can('members.edit') ? '/categories' : null);
  const [editing, setEditing] = useState<Person | 'new' | null>(null);
  const [access, setAccess] = useState<Person | null>(null);
  const [leaving, setLeaving] = useState<Person | null>(null);
  const [sports, setSports] = useState<Person | null>(null);
  const { run, busy, error, setError } = useAction();
  const edit = (target: typeof editing) => { setError(''); setEditing(target); };
  const send = (path: string, method: 'POST' | 'PATCH', body: unknown) => run(async () => {
    await api(path, { method, body });
    setEditing(null);
    saved();
  });
  const person = editing === 'new' || editing === null ? undefined : editing;
  return (
    <Section title="Socios" actions={can('members.edit') && <button type="button" className="link" onClick={() => edit('new')}>Sumar socio</button>}>
      <table className="stack">
        <thead><tr><th scope="col">Socio</th><th scope="col">Tipo</th><th scope="col">DNI</th><th scope="col">Desde</th><td /></tr></thead>
        <tbody>
          {account.people.map((p) => (
            <tr key={p.id}>
              <th scope="row" className="name">{p.lastName}, {p.firstName}{p.status !== 'ACTIVE' && <small>{PERSON_STATUS[p.status]}{p.leftOn && ` el ${day(p.leftOn)}`}</small>}</th>
              <td className="under">{p.categoryName}</td>
              <td className="under">{p.dni ? <><span className="unit">DNI </span>{p.dni}</> : 'Falta el DNI'}</td>
              <td className="off-phone">{day(p.joinedOn)}</td>
              <td className="num main">{p.status !== 'INACTIVE' && (
                <Menu link label="Opciones" name={`de ${p.firstName}`}>
                  <button type="button" onClick={() => setSports(p)}>Disciplinas y becas</button>
                  {can('members.edit') && <button type="button" onClick={() => edit(p)}>Editar</button>}
                  {can('people.invite') && <button type="button" onClick={() => setAccess(p)}>Acceso del socio</button>}
                  {can('members.edit') && <button type="button" disabled={busy} onClick={() => void send(`/people/${p.id}`, 'PATCH', { status: p.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE' })}>
                    {p.status === 'ACTIVE' ? 'Suspender' : 'Reactivar'}
                  </button>}
                  {can('members.edit') && <button type="button" onClick={() => setLeaving(p)}>Dar de baja</button>}
                </Menu>
              )}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {leaving && (
        <Dialog title={`Dar de baja a ${leaving.firstName} ${leaving.lastName}`} onClose={() => setLeaving(null)}>
          <p>La baja es definitiva. Su historia y sus deudas se conservan.</p>
          <div className="dialog-actions">
            <button type="button" className="secondary" onClick={() => setLeaving(null)}>Cancelar</button>
            <button type="button" className="danger" onClick={() => { setLeaving(null); void send(`/people/${leaving.id}`, 'PATCH', { status: 'INACTIVE' }); }}>Dar de baja</button>
          </div>
        </Dialog>
      )}
      {editing === null && <Notice>{error}</Notice>}
      {access && (
        <Dialog title={`Acceso de ${access.firstName} a sus cuotas`} onClose={() => setAccess(null)}>
          <PersonAccess personId={access.id} />
        </Dialog>
      )}
      {sports && (
        <Dialog title={`${sports.firstName} en el club`} onClose={() => setSports(null)}>
          <PersonSports person={sports} changed={() => saved()} edit={() => { setSports(null); edit(sports); }} />
        </Dialog>
      )}
      {editing !== null && (
        <Dialog title={person ? 'Editar socio' : 'Sumar socio a la cuenta'} onClose={() => setEditing(null)}>
          {!categories.data ? categories.error ? <Notice>{categories.error}</Notice> : <Loading /> : (
            <form className="form" onSubmit={(event) => {
              event.preventDefault();
              const body = readPerson(new FormData(event.currentTarget));
              void (person ? send(`/people/${person.id}`, 'PATCH', body) : send(`/accounts/${account.id}/people`, 'POST', body));
            }}>
              <PersonFields categories={categories.data.categories} person={person} />
              <Notice>{error}</Notice>
              <div className="dialog-actions"><button disabled={busy}>Guardar socio</button></div>
            </form>
          )}
        </Dialog>
      )}
    </Section>
  );
}
