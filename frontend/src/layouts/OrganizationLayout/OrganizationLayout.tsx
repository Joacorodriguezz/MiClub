import { useEffect, useState, type FormEvent } from 'react';
import { NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { ClubProvider, useAuth, useClub, useRequest } from '../../features/auth/AuthContext';
import { AccessProvider, useAccess } from '../../features/permissions/AccessContext';
import { ColorField } from '../../features/organizations/ColorField';
import { Dialog } from '../../shared/components/Dialog';
import {
  ChatIcon, ClubIcon, ExitIcon, HomeIcon, MoreIcon, PeopleIcon, TagIcon, TicketIcon, TransferIcon,
} from '../../shared/components/icons';
import { Crest, Field, Loading, Notice } from '../../shared/components/ui';
import { useClubColor } from '../../shared/hooks/useClubColor';
import { useAction } from '../../shared/hooks/useQuery';

/** `needs`: lo que hay que poder hacer para que la opción aparezca. Sin `needs`, la ven todos. */
interface NavItem { to: string; label: string; Icon: typeof HomeIcon; needs?: string }
const DAILY: NavItem[] = [
  { to: '/', label: 'Inicio', Icon: HomeIcon },
  { to: '/cuentas', label: 'Socios', Icon: PeopleIcon, needs: 'members.view' },
  { to: '/cuotas', label: 'Cuotas', Icon: TicketIcon, needs: 'billing.issue' },
  { to: '/cobranza', label: 'Cobranza', Icon: ChatIcon, needs: 'debtors.notify' },
];
const TRANSFERS: NavItem = { to: '/transferencias', label: 'Transferencias', Icon: TransferIcon, needs: 'transfers.reconcile' };
const SETUP: NavItem[] = [
  { to: '/categorias', label: 'Categorías y precios', Icon: TagIcon, needs: 'members.view' },
  { to: '/club', label: 'Configuración del club', Icon: ClubIcon },
];

export function OrganizationLayout() {
  const { session } = useAuth();
  if (session === undefined) return <main className="narrow"><Loading /></main>;
  if (!session) return <Navigate to="/ingresar" replace />;
  return (
    <ClubProvider
      empty={(created) => <main className="narrow"><NewClub created={created} /></main>}
      fallback={({ error, reload }) => (
        <main className="narrow">
          {error ? <><h1>No pudimos abrir tu club</h1><Notice>{error}</Notice><button type="button" onClick={reload}>Reintentar</button><p><SignOut /></p></> : <Loading label="Cargando tus clubes…" />}
        </main>
      )}
    >
      <AccessProvider><Shell /></AccessProvider>
    </ClubProvider>
  );
}

function Shell() {
  const { club } = useClub();
  useClubColor(club.color);
  const { pathname } = useLocation();
  // Al cambiar de pantalla se arranca desde arriba.
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  return (
    <div className="shell">
      <a className="skip" href="#contenido">Ir al contenido</a>
      <div className="side">
        <ClubSwitch />
        <nav aria-label="Principal"><Links items={[...DAILY, TRANSFERS]} /></nav>
        <nav aria-label="Configuración"><Links items={SETUP} /></nav>
        <div className="leave"><SignOut /></div>
      </div>
      <header className="bar"><ClubSwitch /></header>
      {/* Cambiar de club reinicia la pantalla: ningún dato queda del anterior. */}
      <main id="contenido" className="page" tabIndex={-1} key={club.id}><Outlet /></main>
      <Tabs />
    </div>
  );
}

function Links({ items, onClick }: { items: NavItem[]; onClick?: () => void }) {
  const { can } = useAccess();
  return items.filter((item) => !item.needs || can(item.needs)).map(({ to, label, Icon }) => (
    <NavLink key={to} to={to} end={to === '/'} onClick={onClick}><Icon />{label}</NavLink>
  ));
}

function ClubSwitch() {
  const { club, clubs, selectClub } = useClub();
  const navigate = useNavigate();
  return (
    <div className="club">
      <Crest name={club.name} />
      {clubs.length > 1 ? (
        <div className="club-switch">
          <span className="club-name" aria-hidden="true">{club.name}</span>
          <span className="club-change" aria-hidden="true">Cambiar de club</span>
          {/* El selector queda encima del nombre: así se lee entero aunque sea largo. */}
          <select aria-label="Club" value={club.id} onChange={(e) => {
            // La dirección puede apuntar a una cuenta o a un filtro del club anterior.
            navigate('/');
            selectClub(e.target.value);
          }}>
            {clubs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
      ) : <span className="club-name">{club.name}</span>}
    </div>
  );
}

function SignOut() {
  const { signOut } = useAuth();
  return <button type="button" className="link" onClick={() => void signOut()}><ExitIcon />Salir</button>;
}

/** Navegación del celular: lo de todos los días a mano y el resto en «Más». */
function Tabs() {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const { can } = useAccess();
  const more = [TRANSFERS, ...SETUP].filter((item) => !item.needs || can(item.needs));
  const close = () => setOpen(false);
  return (
    <>
      <nav className="tabs" aria-label="Principal">
        <Links items={DAILY} />
        <button type="button" className={more.some((l) => pathname.startsWith(l.to)) ? 'active' : undefined} aria-haspopup="dialog" onClick={() => setOpen(true)}>
          <MoreIcon />Más
        </button>
      </nav>
      {open && (
        <Dialog small title="Más opciones" onClose={close}>
          <ul className="plain menu">
            {more.map((item) => <li key={item.to}><Links items={[item]} onClick={close} /></li>)}
            <li><SignOut /></li>
          </ul>
        </Dialog>
      )}
    </>
  );
}

export function NewClub({ created }: { created: (id: string) => void }) {
  const request = useRequest(null);
  const [name, setName] = useState('');
  const [color, setColor] = useState<string | null>(null);
  const { run, busy, error } = useAction();
  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const response = await request('/organizations', { method: 'POST', body: { name, color: color ?? undefined } });
      created(((await response.json()) as { id: string }).id);
    });
  }
  return (
    <>
      <h1>Creá tu club</h1>
      <p className="muted">Vas a quedar como dueño. Si tu club ya usa MiClub, pedile a quien lo administra que te sume con tu email.</p>
      <form className="sheet form" onSubmit={submit}>
        <Field label="Nombre del club" hint="Es el nombre que van a ver los socios cuando paguen.">
          <input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <ColorField name={name} value={color} onChange={setColor} />
        <Notice>{error}</Notice>
        <button disabled={busy}>{busy ? 'Creando…' : 'Crear club'}</button>
      </form>
    </>
  );
}
