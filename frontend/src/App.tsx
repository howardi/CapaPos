import { Navigate, Route, Routes } from 'react-router-dom';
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

export default function App() {
  const { user } = useAuth();

  if (!user) {
    return <LoginPage />;
  }

  return (
    <Routes>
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
        <Route
          path="/audit"
          element={user.role === 'owner_admin' ? <AuditPage /> : <Navigate to="/" replace />}
        />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
