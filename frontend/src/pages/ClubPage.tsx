import { Link } from 'react-router-dom';
import { SignOut } from '../features/auth/SignOut';
import { useTwoFactor } from '../features/auth/useTwoFactor';
import { useAccess } from '../features/permissions/AccessContext';
import { ClubSwitch } from '../layouts/OrganizationLayout/OrganizationLayout';
import { PageHeader } from '../shared/components/layout';
import { useWide } from '../shared/hooks/useWide';

interface Place { to: string; title: string; detail: string; permission?: string | string[] }
/** En la computadora ya están en el menú. */
const WORK: Place[] = [
  { to: '/cuotas', title: 'Cuotas', detail: 'Emitir el mes y ver los anteriores', permission: 'billing.issue' },
  { to: '/transferencias', title: 'Transferencias', detail: 'Decir de quién es cada una', permission: 'transfers.reconcile' },
  { to: '/disciplinas', title: 'Disciplinas', detail: 'Precios, ligas y categorías por edad', permission: 'members.view' },
  { to: '/planteles', title: 'Planteles', detail: 'Los jugadores de cada categoría', permission: 'squad.view' },
];
const SETTINGS: Place[] = [
  { to: '/categorias', title: 'Tipos de socio', detail: 'Cuánto paga cada uno de cuota social', permission: 'members.view' },
  { to: '/descuentos', title: 'Descuentos y becas', detail: 'Hermanos, dos disciplinas y becados', permission: ['finance.view', 'pricing.manage'] },
  { to: '/club/reglas', title: 'Reglas de cobro', detail: 'Recargo por mora y altas a mitad de mes', permission: ['finance.view', 'pricing.manage'] },
  { to: '/importar', title: 'Importar', detail: 'Socios, desde la planilla que ya usan', permission: 'members.edit' },
  { to: '/club/cobro', title: 'Medio de cobro', detail: 'Con qué pagan los socios y a dónde transfieren' },
  { to: '/club/equipo', title: 'Equipo y permisos', detail: 'Quiénes administran y qué puede hacer cada uno' },
  { to: '/club/actividad', title: 'Actividad', detail: 'Quién hizo qué y cuándo', permission: ['club.settings', 'finance.view'] },
  { to: '/club/configuracion', title: 'Datos del club', detail: 'Nombre, vencimiento, colores y carnet' },
  { to: '/club/ayuda', title: 'Ayuda', detail: 'Cobrar, avisar, importar e identificar transferencias' },
];
/** De la persona, no del club. Solo si se puede activar o ya lo tiene. */
const OWN: Place = { to: '/club/ingreso', title: 'Ingreso en dos pasos', detail: 'Tu cuenta: contraseña y un código del teléfono' };

function Places({ places }: { places: Place[] }) {
  const { can, pendingTransfers, transfersEnabled } = useAccess();
  return (
    <ul className="places rows">
      {places.filter((p) => (!p.permission || can(p.permission)) && (p.to !== '/transferencias' || transfersEnabled || pendingTransfers > 0)).map((p) => (
        <li key={p.to}><Link to={p.to}><span><b>{p.title}</b><small>{p.detail}</small></span>{p.to === '/transferencias' && pendingTransfers > 0 && <span className="muted">{pendingTransfers}</span>}</Link></li>
      ))}
    </ul>
  );
}

/** «Configuración» en la computadora; en el celular es «Más», con lo que no entra en la barra. */
export function ClubPage() {
  const wide = useWide();
  const { can } = useAccess();
  const { offered } = useTwoFactor();
  const settings = offered ? [...SETTINGS, OWN] : SETTINGS;
  if (wide) return <><PageHeader title="Configuración" /><div className="sheet"><Places places={settings} /></div></>;
  return (
    <>
      <PageHeader title="Más"><ClubSwitch /></PageHeader>
      {WORK.some((p) => can(p.permission!)) && <div className="sheet"><Places places={WORK} /></div>}
      <section className="section" aria-labelledby="configuracion"><h2 id="configuracion">Configuración</h2><div className="sheet"><Places places={settings} /></div></section>
      <p><SignOut /></p>
    </>
  );
}
