import { Link, Route, Routes } from 'react-router-dom';
import { AuthProvider } from '../features/auth/AuthContext';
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
          <Route index element={<DashboardPage />} />
          <Route path="cuentas" element={<AccountsPage />} />
          <Route path="cuentas/:id" element={<AccountPage />} />
          <Route path="importar/:id?" element={<ImportPage />} />
          <Route path="cuotas" element={<PeriodsPage />} />
          <Route path="cobranza" element={<CollectionPage />} />
          <Route path="transferencias" element={<TransfersPage />} />
          <Route path="categorias" element={<CategoriesPage />} />
          <Route path="club" element={<SettingsPage />} />
          <Route path="mercado-pago/conectar" element={<ConnectPage />} />
          <Route path="pagos/:id/constancia" element={<ReceiptPage />} />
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
