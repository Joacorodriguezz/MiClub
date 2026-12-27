import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAccess } from '../features/permissions/AccessContext';
import { SignOut } from '../features/auth/SignOut';
import { ClubSwitch } from '../layouts/OrganizationLayout/OrganizationLayout';
import { ChevronIcon, FeeIcon, FileIcon, SettingsIcon, TagIcon, TransferIcon } from '../shared/components/icons';
import { PageHeader } from '../shared/components/layout';

const PLACES: { to: string; title: string; detail: string; icon: ReactNode; permission?: string }[] = [
  { to: '/cuotas', title: 'Cuotas del mes', detail: 'Emitir el mes y ver los anteriores', icon: <FeeIcon size={26} />, permission: 'billing.issue' },
  { to: '/transferencias', title: 'Transferencias', detail: 'Decir de quién es cada una', icon: <TransferIcon size={26} />, permission: 'transfers.reconcile' },
  { to: '/categorias', title: 'Categorías y precios', detail: 'Cuánto paga cada tipo de socio', icon: <TagIcon size={26} />, permission: 'members.view' },
  { to: '/importar', title: 'Importar socios', detail: 'Desde la planilla que ya usan', icon: <FileIcon size={26} />, permission: 'members.edit' },
  { to: '/club/configuracion', title: 'Configuración', detail: 'Datos del club, colores, equipo y permisos', icon: <SettingsIcon size={26} /> },
];

/** Lo que no es de todos los días. */
export function ClubPage() {
  const { can } = useAccess();
  return (
    <>
      <PageHeader title="El club" />
      <div className="narrow-only section"><ClubSwitch /></div>
      <ul className="places rows section">
        {PLACES.filter((p) => !p.permission || can(p.permission)).map((p) => (
          <li key={p.to}><Link to={p.to}>{p.icon}<span><b>{p.title}</b><small>{p.detail}</small></span><ChevronIcon /></Link></li>
        ))}
      </ul>
      <p className="narrow-only"><SignOut /></p>
    </>
  );
}
