import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation, Link } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { AuthProvider, useAuth } from './state/AuthContext';
import { ToastProvider } from './components/Toast';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { FamiliesPage } from './pages/FamiliesPage';
import { MaintenancePage } from './pages/MaintenancePage';
import { ActivitiesPage } from './pages/ActivitiesPage';
import { PaymentsPage } from './pages/PaymentsPage';
import { ReportsPage } from './pages/ReportsPage';
import { AuditPage } from './pages/AuditPage';
import { SettingsPage } from './pages/SettingsPage';
import { UsersPage } from './pages/UsersPage';
import type { Role } from './types';

function Splash() {
  return (
    <div className="splash" role="status" aria-live="polite">
      <div className="splash__mark" aria-hidden="true">
        <span />
      </div>
      <p>Preparing your workspace…</p>
    </div>
  );
}

function RequireAuth() {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <Splash />;
  if (!user) {
    return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />;
  }
  return <Outlet />;
}

function RequireRole({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { user } = useAuth();
  if (!user) return null;
  if (!roles.includes(user.role)) {
    return (
      <div className="forbidden">
        <span className="forbidden__icon">
          <ShieldAlert size={26} aria-hidden="true" />
        </span>
        <h1>This area is restricted</h1>
        <p>
          Your role ({user.role.toLowerCase()}) does not have access to this page. If you believe you need access, ask a society
          administrator to review your role.
        </p>
        <Link to="/" className="btn btn--primary">
          Back to dashboard
        </Link>
      </div>
    );
  }
  return <>{children}</>;
}

function NotFoundPage() {
  return (
    <div className="forbidden">
      <span className="forbidden__icon">
        <ShieldAlert size={26} aria-hidden="true" />
      </span>
      <h1>Page not found</h1>
      <p>The page you were looking for does not exist or has moved.</p>
      <Link to="/" className="btn btn--primary">
        Back to dashboard
      </Link>
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <ToastProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route element={<RequireAuth />}>
              <Route element={<Layout />}>
                <Route index element={<DashboardPage />} />
                <Route path="families" element={<FamiliesPage />} />
                <Route path="maintenance" element={<MaintenancePage />} />
                <Route path="activities" element={<ActivitiesPage />} />
                <Route path="payments" element={<PaymentsPage />} />
                <Route path="reports" element={<ReportsPage />} />
                <Route
                  path="audit"
                  element={
                    <RequireRole roles={['ADMIN', 'CHECKER']}>
                      <AuditPage />
                    </RequireRole>
                  }
                />
                <Route
                  path="settings"
                  element={
                    <RequireRole roles={['ADMIN']}>
                      <SettingsPage />
                    </RequireRole>
                  }
                />
                <Route
                  path="users"
                  element={
                    <RequireRole roles={['ADMIN']}>
                      <UsersPage />
                    </RequireRole>
                  }
                />
                <Route path="*" element={<NotFoundPage />} />
              </Route>
            </Route>
          </Routes>
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
