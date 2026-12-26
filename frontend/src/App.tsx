import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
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
import { SuperAdminPage } from './pages/SuperAdminPage';

export default function App() {
  const { user } = useAuth();

  if (!user) {
    return (
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
        <Route path="*" element={<LoginPage />} />
      </Routes>
    );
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
        <Route path="/settings" element={<SettingsPage />} />
        <Route
          path="/super-admin"
          element={user.role === 'super_admin' ? <SuperAdminPage /> : <Navigate to="/" replace />}
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
