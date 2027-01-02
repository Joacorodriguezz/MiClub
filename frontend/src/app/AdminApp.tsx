import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider } from '../features/auth/AuthContext';
import { Needs } from '../features/permissions/AccessContext';
import { MemberLayout } from '../layouts/MemberLayout/MemberLayout';
import { OrganizationLayout, Page } from '../layouts/OrganizationLayout/OrganizationLayout';
import { AccountPage } from '../pages/AccountPage';
import { ActivityPage } from '../pages/ActivityPage';
import { CardCheckPage } from '../pages/CardCheckPage';
import { CategoriesPage } from '../pages/CategoriesPage';
import { ClubPage } from '../pages/ClubPage';
import { CollectionPage } from '../pages/CollectionPage';
import { ConnectPage } from '../pages/ConnectPage';
import { DebtorsPage } from '../pages/DebtorsPage';
import { DisciplinePage } from '../pages/DisciplinePage';
import { DisciplinesPage } from '../pages/DisciplinesPage';
import { DiscountsPage } from '../pages/DiscountsPage';
import { GuidePage, HelpPage } from '../pages/HelpPage';
import { HomePage } from '../pages/HomePage';
import { DniPage } from '../pages/DniPage';
import { EnterPage } from '../pages/EnterPage';
import { ImportPage } from '../pages/ImportPage';
import { InvitationPage } from '../pages/InvitationPage';
import { LateFeesPage } from '../pages/LateFeesPage';
import { LoginPage } from '../pages/LoginPage';
import { MemberHomePage } from '../pages/MemberHomePage';
import { MemberCardPage } from '../pages/MemberCardPage';
import { MemberHelpPage } from '../pages/MemberHelpPage';
import { MemberPayPage } from '../pages/MemberPayPage';
import { MemberReceiptPage, MemberReceiptsPage } from '../pages/MemberReceiptsPage';
import { PeoplePage } from '../pages/PeoplePage';
import { PaymentReviewsPage } from '../pages/PaymentReviewsPage';
import { PersonPage } from '../pages/PersonPage';
import { PeriodsPage } from '../pages/PeriodsPage';
import { ReceiptPage } from '../pages/ReceiptPage';
import { ResetPage } from '../pages/ResetPage';
import { RulesPage } from '../pages/RulesPage';
import { SettingsPage } from '../pages/SettingsPage';
import { AnthropometryPage } from '../pages/AnthropometryPage';
import { MeasurementsPage } from '../pages/MeasurementsPage';
import { MatchPage } from '../pages/MatchPage';
import { PlayerPage, SquadPage, SquadsPage } from '../pages/SquadsPage';
import { StatusPage } from '../pages/StatusPage';
import { TeamPage } from '../pages/TeamPage';
import { TransfersPage } from '../pages/TransfersPage';
import { ClubTwoFactorPage, MemberTwoFactorPage } from '../pages/TwoFactorPage';
import './admin.css';
import './large-text.css';

/** Socios estaba en /cuentas: los links guardados siguen andando. */
const ToPeople = () => <Navigate to={{ pathname: '/socios', search: useLocation().search }} replace />;

export default function AdminApp() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="ingresar" element={<LoginPage />} />
        <Route path="restablecer" element={<ResetPage />} />
        <Route path="invitacion" element={<InvitationPage />} />
        <Route path="entrar" element={<EnterPage />} />
        <Route path="c/:code" element={<CardCheckPage />} />
        <Route path="estado" element={<StatusPage />} />
        <Route path="socio" element={<MemberLayout />}>
          <Route index element={<MemberHomePage />} />
          <Route path="pagar" element={<MemberPayPage />} />
          <Route path="recibos" element={<MemberReceiptsPage />} />
          <Route path="recibos/:id" element={<MemberReceiptPage />} />
          <Route path="carnet" element={<MemberCardPage />} />
          <Route path="ayuda" element={<MemberHelpPage />} />
          <Route path="ingreso" element={<MemberTwoFactorPage />} />
        </Route>
        <Route element={<OrganizationLayout />}>
          <Route index element={<HomePage />} />
          <Route path="deudores" element={<DebtorsPage />}><Route path=":id" element={<AccountPage />} /></Route>
          <Route element={<PeoplePage />}>
            <Route path="socios" element={null} />
            <Route path="socios/:id" element={<PersonPage />} />
            <Route path="cuentas/:id" element={<AccountPage />} />
          </Route>
          <Route path="cuentas" element={<ToPeople />} />
          <Route path="cobranza" element={<Navigate to="/deudores" replace />} />
          <Route element={<Page />}>
            <Route path="club" element={<ClubPage />} />
            <Route path="club/configuracion" element={<SettingsPage />} />
            <Route path="club/cobro" element={<CollectionPage />} />
            <Route path="club/equipo" element={<TeamPage />} />
            <Route path="club/actividad" element={<Needs permission={['club.settings', 'finance.view']}><ActivityPage /></Needs>} />
            <Route path="club/reglas" element={<RulesPage />} />
            <Route path="recargos" element={<LateFeesPage />} />
            <Route path="pagos/revisar" element={<PaymentReviewsPage />} />
            <Route path="socios/dni" element={<DniPage />} />
            <Route path="club/ingreso" element={<ClubTwoFactorPage />} />
            <Route path="club/ayuda" element={<HelpPage />} />
            <Route path="club/ayuda/:slug" element={<GuidePage />} />
            <Route path="disciplinas" element={<Needs permission="members.view"><DisciplinesPage /></Needs>} />
            <Route path="disciplinas/:id" element={<Needs permission="members.view"><DisciplinePage /></Needs>} />
            <Route path="descuentos" element={<Needs permission={['finance.view', 'pricing.manage']}><DiscountsPage /></Needs>} />
            <Route path="importar/:id?" element={<Needs permission="members.edit"><ImportPage /></Needs>} />
            <Route path="cuotas" element={<Needs permission="billing.issue"><PeriodsPage /></Needs>} />
            <Route path="transferencias" element={<Needs permission="transfers.reconcile"><TransfersPage /></Needs>} />
            <Route path="planteles" element={<Needs permission="squad.view"><SquadsPage /></Needs>} />
            <Route path="planteles/partido/:id" element={<Needs permission="squad.view"><MatchPage /></Needs>} />
            <Route path="planteles/jugador/:id" element={<Needs permission="squad.view"><PlayerPage /></Needs>} />
            <Route path="planteles/jugador/:id/antropometria" element={<Needs permission="anthropometry.manage"><AnthropometryPage /></Needs>} />
            <Route path="planteles/:leagueId/mediciones" element={<Needs permission="measurements.manage"><MeasurementsPage /></Needs>} />
            <Route path="planteles/:leagueId" element={<Needs permission="squad.view"><SquadPage /></Needs>} />
            <Route path="categorias" element={<Needs permission="members.view"><CategoriesPage /></Needs>} />
            <Route path="mercado-pago/conectar" element={<ConnectPage />} />
            <Route path="pagos/:id/constancia" element={<Needs permission="finance.view"><ReceiptPage /></Needs>} />
          </Route>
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
