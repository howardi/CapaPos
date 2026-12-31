import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import { onboardingDecision } from './lib/onboarding';
import { Layout } from './components/Layout';

const Homepage = lazy(() => import('./pages/public/Homepage').then((m) => ({ default: m.Homepage })));
const PublicLayout = lazy(() => import('./pages/public/PublicLayout').then((m) => ({ default: m.PublicLayout })));
const FeaturesPage = lazy(() => import('./pages/public/FeaturesPage').then((m) => ({ default: m.FeaturesPage })));
const PricingPage = lazy(() => import('./pages/public/PricingPage').then((m) => ({ default: m.PricingPage })));
const PublicRepairsPage = lazy(() => import('./pages/public/RepairsPage').then((m) => ({ default: m.RepairsPage })));
const OfflineSyncPage = lazy(() => import('./pages/public/OfflineSyncPage').then((m) => ({ default: m.OfflineSyncPage })));
const ResourcesPage = lazy(() => import('./pages/public/ResourcesPage').then((m) => ({ default: m.ResourcesPage })));
const LoginPage = lazy(() => import('./pages/LoginPage').then((m) => ({ default: m.LoginPage })));
const ForgotPasswordPage = lazy(() =>
  import('./pages/ForgotPasswordPage').then((m) => ({ default: m.ForgotPasswordPage })),
);
const RegisterPage = lazy(() => import('./pages/RegisterPage').then((m) => ({ default: m.RegisterPage })));
const VerifyPage = lazy(() => import('./pages/VerifyPage').then((m) => ({ default: m.VerifyPage })));
const SignPage = lazy(() => import('./pages/SignPage').then((m) => ({ default: m.SignPage })));
const OnboardingPage = lazy(() => import('./pages/OnboardingPage').then((m) => ({ default: m.OnboardingPage })));
const DashboardPage = lazy(() => import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const PosPage = lazy(() => import('./pages/PosPage').then((m) => ({ default: m.PosPage })));
const InventoryPage = lazy(() => import('./pages/InventoryPage').then((m) => ({ default: m.InventoryPage })));
const WarrantyPage = lazy(() => import('./pages/WarrantyPage').then((m) => ({ default: m.WarrantyPage })));
const CustomersPage = lazy(() => import('./pages/CustomersPage').then((m) => ({ default: m.CustomersPage })));
const TransfersPage = lazy(() => import('./pages/TransfersPage').then((m) => ({ default: m.TransfersPage })));
const SalesPage = lazy(() => import('./pages/SalesPage').then((m) => ({ default: m.SalesPage })));
const ZReportPage = lazy(() => import('./pages/ZReportPage').then((m) => ({ default: m.ZReportPage })));
const ProfitLossPage = lazy(() => import('./pages/ProfitLossPage').then((m) => ({ default: m.ProfitLossPage })));
const ImportExportPage = lazy(() => import('./pages/ImportExportPage').then((m) => ({ default: m.ImportExportPage })));
const SyncPage = lazy(() => import('./pages/SyncPage').then((m) => ({ default: m.SyncPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const CreditPage = lazy(() => import('./pages/CreditPage').then((m) => ({ default: m.CreditPage })));
const AuditPage = lazy(() => import('./pages/AuditPage').then((m) => ({ default: m.AuditPage })));
const RepairsPage = lazy(() => import('./pages/RepairsPage').then((m) => ({ default: m.RepairsPage })));
const SuppliersPage = lazy(() => import('./pages/SuppliersPage').then((m) => ({ default: m.SuppliersPage })));
const ShiftsPage = lazy(() => import('./pages/ShiftsPage').then((m) => ({ default: m.ShiftsPage })));
const DigestPage = lazy(() => import('./pages/DigestPage').then((m) => ({ default: m.DigestPage })));
const SuperAdminPage = lazy(() => import('./pages/SuperAdminPage').then((m) => ({ default: m.SuperAdminPage })));
const SubscriptionPage = lazy(() => import('./pages/SubscriptionPage').then((m) => ({ default: m.SubscriptionPage })));
const ExpensesPage = lazy(() => import('./pages/ExpensesPage').then((m) => ({ default: m.ExpensesPage })));
const AccountingPage = lazy(() => import('./pages/AccountingPage').then((m) => ({ default: m.AccountingPage })));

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

function RouteFallback() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center" role="status" aria-label="Loading">
      <span className="h-8 w-8 animate-spin rounded-full border-2 border-navy-700 border-t-emerald-500" />
    </div>
  );
}

/**
 * Shown while the app has a session but no server answer about the store yet. Reaching the
 * dashboard before this resolves is what used to make a returning owner look like a new signup.
 */
function StoreLoading() {
  return (
    <div
      className="flex min-h-screen flex-col items-center justify-center gap-4 bg-navy-900"
      role="status"
      aria-live="polite"
    >
      <span className="h-9 w-9 animate-spin rounded-full border-2 border-navy-700 border-t-emerald-500" />
      <p className="text-sm text-slate-400">Loading your store…</p>
    </div>
  );
}

/** Only the owner of a store the server says is unconfigured may open the wizard, anywhere. */
function OnboardingRoute() {
  const { user, settings, settingsStatus } = useAuth();
  const decision = onboardingDecision(user, settings, settingsStatus);
  if (decision === 'loading') return <StoreLoading />;
  if (decision === 'wizard') return <OnboardingPage />;
  return <Navigate to={user?.is_super_admin ? '/super-admin' : '/'} replace />;
}

export default function App() {
  const { user, settings, settingsStatus } = useAuth();
  const location = useLocation();

  // Customers scan a QR on the receipt, so the portal must render without a session. The same is true of
  // a signing link opened on a phone that has never heard of this shop.
  if (location.pathname.startsWith('/verify') || location.pathname.startsWith('/sign')) {
    return (
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route path="/verify" element={<VerifyPage />} />
          <Route path="/verify/:receiptCode" element={<VerifyPage />} />
          <Route path="/sign/:token" element={<SignPage />} />
        </Routes>
      </Suspense>
    );
  }

  if (!user) {
    // Deep links (and a session that expired mid-shift) still land on sign-in.
    return (
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route element={<PublicLayout />}>
            <Route path="/" element={<Homepage />} />
            <Route path="/features" element={<FeaturesPage />} />
            <Route path="/pricing" element={<PricingPage />} />
            <Route path="/repairs" element={<PublicRepairsPage />} />
            <Route path="/offline-sync" element={<OfflineSyncPage />} />
            <Route path="/resources" element={<ResourcesPage />} />
          </Route>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      </Suspense>
    );
  }

  const decision = onboardingDecision(user, settings, settingsStatus);
  if (decision === 'loading') {
    return <StoreLoading />;
  }
  if (decision === 'wizard' && location.pathname !== '/onboarding') {
    return (
      <Suspense fallback={<RouteFallback />}>
        <Navigate to="/onboarding" replace />
      </Suspense>
    );
  }

  return (
    <Suspense fallback={<RouteFallback />}>
      <Routes>
        <Route path="/onboarding" element={<OnboardingRoute />} />
        <Route element={<Layout />}>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/pos" element={<PosPage />} />
          <Route path="/inventory" element={<InventoryPage />} />
          <Route path="/warranty" element={<WarrantyPage />} />
          <Route path="/customers" element={<CustomersPage />} />
          <Route path="/transfers" element={<TransfersPage />} />
          <Route path="/sales" element={<SalesPage />} />
          <Route path="/zreport" element={<ZReportPage />} />
          <Route
            path="/reports/pnl"
            element={user.role === 'cashier' ? <Navigate to="/" replace /> : <ProfitLossPage />}
          />
          <Route path="/import-export" element={<ImportExportPage />} />
          <Route path="/sync" element={<SyncPage />} />
          <Route path="/credit" element={<CreditPage />} />
          <Route path="/repairs" element={<RepairsPage />} />
          <Route path="/suppliers" element={<SuppliersPage />} />
          <Route
            path="/expenses"
            element={user.role === 'cashier' ? <Navigate to="/" replace /> : <ExpensesPage />}
          />
          <Route
            path="/accounting"
            element={user.role === 'cashier' ? <Navigate to="/" replace /> : <AccountingPage />}
          />
          <Route path="/shifts" element={<ShiftsPage />} />
          <Route
            path="/digest"
            element={user.role === 'cashier' ? <Navigate to="/" replace /> : <DigestPage />}
          />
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
          <Route
            path="/settings"
            element={user.role === 'owner_admin' ? <SettingsPage /> : <Navigate to="/" replace />}
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </Suspense>
  );
}
