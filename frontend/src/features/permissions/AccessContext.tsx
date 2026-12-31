import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useClubQuery } from '../auth/AuthContext';
import { Empty } from '../../shared/components/layout';
import { Loading, Notice } from '../../shared/components/ui';
import { canDo, type Access } from './permissions';

interface AccessValue {
  role: Access['role'];
  permissions: string[];
  /** ¿Puede hacer esto? Acepta un permiso o una lista de alternativas. */
  can: (needed: string | readonly string[]) => boolean;
  /** Nombre del permiso para decirlo en una frase. */
  label: (permission: string) => string;
  /** Transferencias sin identificar, para el menú. */
  pendingTransfers: number;
  transfersEnabled: boolean;
}

const AccessContext = createContext<AccessValue | null>(null);

/**
 * Lo que la persona puede hacer en el club actual. Se vuelve a pedir en cada pantalla: si el dueño le
 * saca un permiso, lo deja de ver al cambiar de pantalla (y la API lo corta en el momento).
 */
export function AccessProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const query = useClubQuery<Access>('/access');
  const { reload } = query;
  useEffect(() => { reload(); }, [pathname, reload]);
  useEffect(() => {
    const refresh = () => reload();
    window.addEventListener('collection-rules-saved', refresh);
    return () => window.removeEventListener('collection-rules-saved', refresh);
  }, [reload]);
  const data = query.data;
  const value = useMemo<AccessValue | null>(() => {
    if (!data) return null;
    const permissions = data.permissions;
    return {
      role: data.role,
      permissions,
      can: (needed) => canDo(permissions, needed),
      label: (permission) => data.labels[permission] ?? permission,
      pendingTransfers: data.pendingTransfers ?? 0,
      transfersEnabled: data.transfersEnabled,
    };
  }, [data]);
  if (!value) {
    return query.error
      ? <main className="narrow"><Notice>{query.error}</Notice><button type="button" onClick={reload}>Reintentar</button></main>
      : <main className="narrow"><Loading label="Cargando tus permisos…" /></main>;
  }
  return <AccessContext.Provider value={value}>{children}</AccessContext.Provider>;
}

export function useAccess(): AccessValue {
  const value = useContext(AccessContext);
  if (!value) throw new Error('Falta AccessProvider');
  return value;
}

/** Pantalla que pide un permiso. Sin él, explica cuál falta y a quién pedirlo, en vez de una pantalla rota. */
export function Needs({ permission, children, fallback }: { permission: string | readonly string[]; children: ReactNode; fallback?: ReactNode }) {
  const { can, label } = useAccess();
  if (can(permission)) return <>{children}</>;
  if (fallback) return <>{fallback}</>;
  const names = (typeof permission === 'string' ? [permission] : permission).map((p) => `«${label(p)}»`).join(' o ');
  return (
    <Empty title="No tenés acceso a esta pantalla">
      Te falta el permiso {names}. Pedíselo al dueño del club.
    </Empty>
  );
}
