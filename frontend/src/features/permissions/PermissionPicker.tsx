import { useClubQuery } from '../auth/AuthContext';
import { Loading, Notice } from '../../shared/components/ui';
import { toggle, type PermissionInfo, type PermissionTemplate } from './permissions';

interface Catalog { permissions: PermissionInfo[]; templates: PermissionTemplate[] }

/** Catálogo del club (solo lo pide el dueño). */
export function useCatalog() {
  return useClubQuery<Catalog>('/permissions/catalog');
}

/**
 * Casillas de permisos con plantillas para arrancar. Las plantillas solo tildan casillas: lo que queda
 * es lo que el dueño deje marcado, y se puede cambiar después.
 */
export function PermissionPicker({ catalog, value, onChange, disabled, name }: {
  catalog: Catalog; value: string[]; onChange: (next: string[]) => void; disabled?: boolean; name: string;
}) {
  return (
    <fieldset className="permissions" disabled={disabled}>
      <legend>Qué puede hacer</legend>
      <div className="segments" role="group" aria-label="Empezar desde una plantilla">
        {catalog.templates.map((t) => (
          <button key={t.id} type="button" className="secondary" title={t.description} onClick={() => onChange([...t.permissions])}>{t.label}</button>
        ))}
        <button type="button" className="link" onClick={() => onChange([])}>Ninguno</button>
      </div>
      <ul className="plain checks-list">
        {catalog.permissions.map((p) => (
          <li key={p.key}>
            <label className="check">
              <input type="checkbox" name={name} value={p.key} checked={value.includes(p.key)}
                onChange={(event) => onChange(toggle(value, p.key, event.currentTarget.checked, catalog.permissions))} />
              <span><strong>{p.label}</strong><small>{p.description}</small></span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

export function CatalogLoaded({ query, children }: { query: ReturnType<typeof useCatalog>; children: (catalog: Catalog) => React.ReactNode }) {
  if (query.data) return <>{children(query.data)}</>;
  return query.error ? <Notice>{query.error}</Notice> : <Loading />;
}
