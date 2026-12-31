import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { Needs, useAccess } from '../features/permissions/AccessContext';
import { Dialog } from '../shared/components/Dialog';
import { Done, Empty, PageHeader } from '../shared/components/layout';
import { Field, Loaded, Notice, Section, Table } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { DniConflicts, MissingDni, PersonRef } from '../shared/types/api';

interface Editing { person: PersonRef; dni: string }

export function DniPage() {
  return <Needs permission="members.view"><Dni /></Needs>;
}

/** Socios sin DNI o con el DNI de otro. Se corrigen acá mismo, de a uno. */
function Dni() {
  const { can } = useAccess();
  const missing = useClubQuery<MissingDni>('/people/missing-dni');
  const repeated = useClubQuery<DniConflicts>('/people/dni-conflicts');
  const [editing, setEditing] = useState<Editing | null>(null);
  const [done, setDone] = useState('');
  const edit = can('members.edit');
  const open = (person: PersonRef, dni = '') => { setDone(''); setEditing({ person, dni }); };
  const family = (p: PersonRef) => <Link className="tap" to={`/cuentas/${p.accountId}`}>{p.accountName}</Link>;
  return (
    <>
      <PageHeader title="DNI de los socios" back={{ to: '/cuentas', label: 'Socios' }}><p>Cada socio tiene que tener su DNI, y no puede ser el de otro.</p></PageHeader>
      <Done>{done}</Done>
      <Loaded query={repeated}>
        {({ groups, total }) => groups.length === 0 ? null : (
          <Section title={`DNI repetidos: ${total}`}>
            <p>Hay más de un socio con el mismo número. Corregí el que esté mal. Si es la misma persona cargada dos veces, dale de baja a una desde su ficha.</p>
            <Table stack caption="Socios con el mismo DNI" head={['Socio', 'DNI', 'Familia', '']}>
              {groups.flatMap((g) => g.people.map((p) => (
                <tr key={p.id}>
                  <th scope="row" className="name">{p.lastName}, {p.firstName}</th>
                  <td className="side">{p.dni}</td>
                  <td className="under">{family(p)}</td>
                  <td className="act">{edit && <button type="button" className="link" onClick={() => open(p, p.dni)}>Corregir<span className="sr"> el DNI de {p.firstName} {p.lastName}</span></button>}</td>
                </tr>
              )))}
            </Table>
          </Section>
        )}
      </Loaded>
      <Loaded query={missing}>
        {({ people, total }) => people.length === 0 ? repeated.data?.groups.length === 0 && <Empty title="Todos los socios tienen su DNI" /> : (
          <Section title={`Sin DNI: ${total}`}>
            <Table stack caption="Socios sin DNI" head={['Socio', 'Tipo', 'Familia', '']}>
              {people.map((p) => (
                <tr key={p.id}>
                  <th scope="row" className="name">{p.lastName}, {p.firstName}</th>
                  <td className="side">{p.categoryName}</td>
                  <td className="under">{family(p)}</td>
                  <td className="act">{edit && <button type="button" className="link" onClick={() => open(p)}>Cargar DNI<span className="sr"> de {p.firstName} {p.lastName}</span></button>}</td>
                </tr>
              ))}
            </Table>
            {total > people.length && <p>Son {total.toLocaleString('es-AR')}. Los demás aparecen a medida que los completás.</p>}
          </Section>
        )}
      </Loaded>
      {!edit && <p>Para corregirlos hace falta el permiso «Editar padrón». Lo asigna el dueño del club.</p>}
      {editing && (
        <Dialog title={`DNI de ${editing.person.firstName} ${editing.person.lastName}`} onClose={() => setEditing(null)}>
          <DniForm {...editing} saved={(text) => { setEditing(null); setDone(text); missing.reload(); repeated.reload(); }} />
        </Dialog>
      )}
    </>
  );
}

function DniForm({ person: p, dni, saved }: Editing & { saved: (message: string) => void }) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  return (
    <form className="form" onSubmit={(event) => {
      event.preventDefault();
      const value = new FormData(event.currentTarget).get('dni');
      void run(async () => {
        await api(`/people/${p.id}`, { method: 'PATCH', body: { dni: value } });
        saved(`Se guardó el DNI de ${p.firstName} ${p.lastName}.`);
      });
    }}>
      <Field label="DNI" hint="Con o sin puntos."><input name="dni" required inputMode="numeric" autoComplete="off" maxLength={15} defaultValue={dni} /></Field>
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy}>{busy ? 'Guardando…' : 'Guardar DNI'}</button></div>
    </form>
  );
}
