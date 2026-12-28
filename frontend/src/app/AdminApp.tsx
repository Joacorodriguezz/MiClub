import { Link, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import { PageHeader } from '../shared/components/layout';
import { AuthProvider } from '../features/auth/AuthContext';
import { Needs, useAccess } from '../features/permissions/AccessContext';
import { MemberLayout } from '../layouts/MemberLayout/MemberLayout';
import { OrganizationLayout } from '../layouts/OrganizationLayout/OrganizationLayout';
import { AccountPage } from '../pages/AccountPage';
import { AccountsPage } from '../pages/AccountsPage';
import { CategoriesPage } from '../pages/CategoriesPage';
import { CollectionPage } from '../pages/CollectionPage';
import { ConnectPage } from '../pages/ConnectPage';
import { DashboardPage } from '../pages/DashboardPage';
import { EnterPage } from '../pages/EnterPage';
import { ImportPage } from '../pages/ImportPage';
import { InvitationPage } from '../pages/InvitationPage';
import { LoginPage } from '../pages/LoginPage';
import { MemberHomePage } from '../pages/MemberHomePage';
import { MemberPaymentsPage } from '../pages/MemberPaymentsPage';
import { PeriodsPage } from '../pages/PeriodsPage';
import { ReceiptPage } from '../pages/ReceiptPage';
import { ResetPage } from '../pages/ResetPage';
import { SettingsPage } from '../pages/SettingsPage';
import { StatusPage } from '../pages/StatusPage';
import { TransfersPage } from '../pages/TransfersPage';
import './admin.css';

/** Inicio de quien no ve la plata: lo que puede hacer, sin un resumen que no le corresponde. */
function Welcome(): ReactNode {
  const { permissions, label } = useAccess();
  return (
    <>
      <PageHeader title="Inicio"><p>Estas son las cosas que podés hacer en el club.</p></PageHeader>
      <div className="sheet">
        {permissions.length === 0 ? <p>Todavía no tenés permisos. Pedíselos al dueño del club.</p> : <ul className="plain">{permissions.map((p) => <li key={p}>{label(p)}</li>)}</ul>}
      </div>
    </>
  );
}

export default function AdminApp() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="ingresar" element={<LoginPage />} />
        <Route path="restablecer" element={<ResetPage />} />
        <Route path="invitacion" element={<InvitationPage />} />
        <Route path="entrar" element={<EnterPage />} />
        <Route path="estado" element={<StatusPage />} />
        <Route path="socio" element={<MemberLayout />}>
          <Route index element={<MemberHomePage />} />
          <Route path="pagos" element={<MemberPaymentsPage />} />
        </Route>
        <Route element={<OrganizationLayout />}>
          <Route index element={<Needs permission="finance.view" fallback={<Welcome />}><DashboardPage /></Needs>} />
          <Route path="cuentas" element={<Needs permission="members.view"><AccountsPage /></Needs>} />
          <Route path="cuentas/:id" element={<Needs permission="members.view"><AccountPage /></Needs>} />
          <Route path="importar/:id?" element={<Needs permission="members.edit"><ImportPage /></Needs>} />
          <Route path="cuotas" element={<Needs permission="billing.issue"><PeriodsPage /></Needs>} />
          <Route path="cobranza" element={<Needs permission="debtors.notify"><CollectionPage /></Needs>} />
          <Route path="transferencias" element={<Needs permission="transfers.reconcile"><TransfersPage /></Needs>} />
          <Route path="categorias" element={<Needs permission="members.view"><CategoriesPage /></Needs>} />
          <Route path="club" element={<SettingsPage />} />
          <Route path="mercado-pago/conectar" element={<ConnectPage />} />
          <Route path="pagos/:id/constancia" element={<Needs permission="finance.view"><ReceiptPage /></Needs>} />
        </Route>
        <Route path="*" element={
          <main className="narrow">
            <h1>Esta página no existe</h1>
            <p>Puede que el link esté incompleto o que la pantalla haya cambiado de lugar.</p>
            <p><Link className="button" to="/">Ir al inicio</Link></p>
          </main>
        } />
      </Routes>
    </AuthProvider>
  );
}
