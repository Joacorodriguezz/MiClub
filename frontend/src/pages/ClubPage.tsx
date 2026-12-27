import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAccess } from '../features/permissions/AccessContext';
import { SignOut } from '../features/auth/SignOut';
import { ClubSwitch } from '../layouts/OrganizationLayout/OrganizationLayout';
import { BallIcon, ChevronIcon, ClockIcon, DiscountIcon, FeeIcon, FileIcon, PeopleIcon, SettingsIcon, TagIcon, TransferIcon } from '../shared/components/icons';
import { PageHeader } from '../shared/components/layout';
import { Section } from '../shared/components/ui';

interface Place { to: string; title: string; detail: string; icon: ReactNode; permission?: string | string[] }
const GROUPS: { title: string; places: Place[] }[] = [
  { title: 'Todos los meses', places: [
    { to: '/cuotas', title: 'Cuotas del mes', detail: 'Emitir el mes y ver los anteriores', icon: <FeeIcon size={26} />, permission: 'billing.issue' },
    { to: '/transferencias', title: 'Transferencias', detail: 'Decir de quién es cada una', icon: <TransferIcon size={26} />, permission: 'transfers.reconcile' },
  ] },
  { title: 'Armar el club', places: [
    { to: '/disciplinas', title: 'Disciplinas', detail: 'Precios, ligas y categorías por edad', icon: <BallIcon size={26} />, permission: 'members.view' },
    { to: '/categorias', title: 'Tipos de socio', detail: 'Cuánto paga cada uno de cuota social', icon: <TagIcon size={26} />, permission: 'members.view' },
    { to: '/descuentos', title: 'Descuentos y becas', detail: 'Hermanos, dos disciplinas y becados', icon: <DiscountIcon size={26} />, permission: ['finance.view', 'pricing.manage'] },
    { to: '/importar', title: 'Importar socios', detail: 'Desde la planilla que ya usan', icon: <FileIcon size={26} />, permission: 'members.edit' },
  ] },
  { title: 'Administrar', places: [
    { to: '/club/equipo', title: 'Equipo y permisos', detail: 'Quiénes administran y qué puede hacer cada uno', icon: <PeopleIcon size={26} /> },
    { to: '/club/actividad', title: 'Actividad', detail: 'Quién hizo qué y cuándo', icon: <ClockIcon size={26} />, permission: ['club.settings', 'finance.view'] },
    { to: '/club/configuracion', title: 'Configuración', detail: 'Datos del club, colores y Mercado Pago', icon: <SettingsIcon size={26} /> },
  ] },
];

/** Lo que no es de todos los días. */
export function ClubPage() {
  const { can } = useAccess();
  return (
    <>
      <PageHeader title="El club" />
      <div className="narrow-only section"><ClubSwitch /></div>
      {GROUPS.map((g) => ({ ...g, places: g.places.filter((p) => !p.permission || can(p.permission)) })).filter((g) => g.places.length > 0).map((g) => (
        <Section key={g.title} title={g.title}>
          <ul className="places rows">
            {g.places.map((p) => <li key={p.to}><Link to={p.to}>{p.icon}<span><b>{p.title}</b><small>{p.detail}</small></span><ChevronIcon /></Link></li>)}
          </ul>
        </Section>
      ))}
      <p className="narrow-only"><SignOut /></p>
    </>
  );
}
