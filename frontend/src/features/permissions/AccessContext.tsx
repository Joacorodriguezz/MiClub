import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useClub } from '../auth/AuthContext';
import { Empty } from '../../shared/components/layout';
import type { Role } from '../../shared/types/api';

interface AccessValue {
  role: Role;
  permissions: string[];
  /** ¿Puede hacer esto? Acepta un permiso o una lista de alternativas. */
  can: (needed: string | readonly string[]) => boolean;
  label: (permission: string) => string;
}
const AccessContext = createContext<AccessValue | null>(null);

const EVERYONE = [
  'finance.view', 'payments.record', 'payments.void', 'billing.issue', 'discounts.manage', 'debtors.notify', 'members.view', 'members.edit',
  'people.invite', 'transfers.reconcile', 'pricing.manage',
];

/**
 * Lo que la persona puede hacer en el club actual. Misma forma que la de los permisos por persona (#38), que la
 * reemplaza al integrarse: hoy la API solo distingue al dueño, y quien administra puede todo lo demás.
 */
export function AccessProvider({ children }: { children: ReactNode }) {
  const { role } = useClub().club;
  const value = useMemo<AccessValue>(() => {
    const permissions = role === 'OWNER' ? [...EVERYONE, 'club.settings'] : EVERYONE;
    return { role, permissions, can: (needed) => [needed].flat().some((p) => permissions.includes(p)), label: (permission) => permission };
  }, [role]);
  return <AccessContext.Provider value={value}>{children}</AccessContext.Provider>;
}

export function useAccess(): AccessValue {
  const value = useContext(AccessContext);
  if (!value) throw new Error('Falta AccessProvider');
  return value;
}

/** Pantalla que pide un permiso. Sin él, dice a quién pedirlo en vez de mostrar una pantalla rota. */
export function Needs({ permission, children, fallback }: { permission: string | readonly string[]; children: ReactNode; fallback?: ReactNode }) {
  const { can } = useAccess();
  if (can(permission)) return <>{children}</>;
  if (fallback) return <>{fallback}</>;
  return <Empty title="No tenés acceso a esta pantalla">Pedíselo al dueño del club.</Empty>;
}
