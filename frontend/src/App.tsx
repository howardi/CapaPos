import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { PosPage } from './pages/PosPage';
import { InventoryPage } from './pages/InventoryPage';
import { WarrantyPage } from './pages/WarrantyPage';
import { CustomersPage } from './pages/CustomersPage';
import { TransfersPage } from './pages/TransfersPage';
import { SalesPage } from './pages/SalesPage';
import { ZReportPage } from './pages/ZReportPage';
import { ImportExportPage } from './pages/ImportExportPage';
import { SyncPage } from './pages/SyncPage';
import { SettingsPage } from './pages/SettingsPage';
import { CreditPage } from './pages/CreditPage';
import { AuditPage } from './pages/AuditPage';
import { RepairsPage } from './pages/RepairsPage';
import { SuppliersPage } from './pages/SuppliersPage';
import { ShiftsPage } from './pages/ShiftsPage';
import { DigestPage } from './pages/DigestPage';
import { OnboardingPage } from './pages/OnboardingPage';
import { SuperAdminPage } from './pages/SuperAdminPage';
import { SubscriptionPage } from './pages/SubscriptionPage';
import { VerifyPage } from './pages/VerifyPage';
import { ExpensesPage } from './pages/ExpensesPage';
import { Homepage } from './pages/Homepage';

function Forbidden({ message }: { message: string }) {
  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <div className="card max-w-md p-8 text-center">
        <h2 className="text-lg font-semibold text-slate-200">403 — Forbidden</h2>
        <p className="mt-2 text-sm text-slate-400">{message}</p>
      </div>
    </div>
  );
}

export default function App() {
  const { user, settings } = useAuth();
  const location = useLocation();

  // Customers scan a QR on the receipt, so the portal must render without a session.
  if (location.pathname.startsWith('/verify')) {
    return (
      <Routes>
        <Route path="/verify" element={<VerifyPage />} />
        <Route path="/verify/:receiptCode" element={<VerifyPage />} />
      </Routes>
    );
  }

  if (!user) {
    // Deep links (and a session that expired mid-shift) still land on sign-in.
    return (
      <Routes>
        <Route path="/" element={<Homepage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  if (
    user.role === 'owner_admin' &&
    !settings.onboarding_completed &&
    location.pathname !== '/onboarding'
  ) {
    return <Navigate to="/onboarding" replace />;
  }

  return (
    <Routes>
      <Route path="/onboarding" element={<OnboardingPage />} />
      <Route element={<Layout />}>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/pos" element={<PosPage />} />
        <Route path="/inventory" element={<InventoryPage />} />
        <Route path="/warranty" element={<WarrantyPage />} />
        <Route path="/customers" element={<CustomersPage />} />
        <Route path="/transfers" element={<TransfersPage />} />
        <Route path="/sales" element={<SalesPage />} />
        <Route path="/zreport" element={<ZReportPage />} />
        <Route path="/import-export" element={<ImportExportPage />} />
        <Route path="/sync" element={<SyncPage />} />
        <Route path="/credit" element={<CreditPage />} />
        <Route path="/repairs" element={<RepairsPage />} />
        <Route path="/suppliers" element={<SuppliersPage />} />
        <Route path="/expenses" element={user.role === 'cashier' ? <Navigate to="/" replace /> : <ExpensesPage />} />
        <Route path="/shifts" element={<ShiftsPage />} />
        <Route path="/digest" element={user.role === 'cashier' ? <Navigate to="/" replace /> : <DigestPage />} />
        <Route
          path="/audit"
          element={user.role === 'owner_admin' ? <AuditPage /> : <Navigate to="/" replace />}
        />
        <Route
          path="/subscription"
          element={user.role === 'owner_admin' ? <SubscriptionPage /> : <Navigate to="/" replace />}
        />
        <Route
          path="/super-admin"
          element={
            user.is_super_admin ? (
              <SuperAdminPage />
            ) : (
              <Forbidden message="Super admin access required. This area is restricted to platform administrators." />
            )
          }
        />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
