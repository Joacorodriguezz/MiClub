import { Field } from '../../shared/components/ui';
import type { Category, Person } from '../../shared/types/api';

export function PersonFields({ categories, person }: { categories: Category[]; person?: Pick<Person, 'lastName' | 'firstName' | 'categoryId' | 'dni' | 'birthDate' | 'joinedOn'> }) {
  return (
    <div className="grid">
      <Field label="Apellido"><input name="lastName" required maxLength={100} defaultValue={person?.lastName} /></Field>
      <Field label="Nombre"><input name="firstName" required maxLength={100} defaultValue={person?.firstName} /></Field>
      <Field label="Tipo de socio">
        <select name="categoryId" required defaultValue={person?.categoryId}>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </Field>
      <Field label="DNI" hint="Con o sin puntos."><input name="dni" required inputMode="numeric" maxLength={15} defaultValue={person?.dni ?? ''} /></Field>
      <Field label="Nacimiento (opcional)"><input name="birthDate" type="date" defaultValue={person?.birthDate ?? ''} /></Field>
      <Field label="Ingreso al club" hint="Vacío: desde hoy. No se le cobran meses anteriores."><input name="joinedOn" type="date" defaultValue={person?.joinedOn ?? ''} /></Field>
    </div>
  );
}

export const readPerson = (form: FormData) =>
  Object.fromEntries(['lastName', 'firstName', 'categoryId', 'dni', 'birthDate', 'joinedOn'].map((k) => [k, form.get(k)]));
