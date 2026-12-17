import { Component, lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth, type Role } from './lib/auth';
import { supabaseConfigured } from './lib/supabase';
import Layout from './components/Layout';
import { ErrorState, Spinner } from './components/ui';
import Landing from './pages/Landing';
import { ForgotPassword, Login, Register, ResetPassword } from './pages/auth/AuthPages';

const AdminDashboard = lazy(() => import('./pages/AdminDashboard'));
const StaffDashboard = lazy(() => import('./pages/StaffDashboard'));
const CustomerDashboard = lazy(() => import('./pages/CustomerDashboard'));
const EquipmentList = lazy(() => import('./pages/EquipmentList'));
const EquipmentDetail = lazy(() => import('./pages/EquipmentDetail'));
const Bookings = lazy(() => import('./pages/Bookings'));
const Inspections = lazy(() => import('./pages/Inspections'));
const InspectionPage = lazy(() => import('./pages/InspectionPage'));
const Repairs = lazy(() => import('./pages/Repairs'));
const Disputes = lazy(() => import('./pages/Disputes'));
const DisputeDetail = lazy(() => import('./pages/DisputeDetail'));
const MemoryEngine = lazy(() => import('./pages/MemoryEngine'));
const Users = lazy(() => import('./pages/Users'));

class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    console.error('[RentTrace] Render error', error);
  }
  render() {
    if (this.state.error) return <div className="p-8"><ErrorState message={`This page crashed: ${this.state.error.message}`} onRetry={() => this.setState({ error: null })} /></div>;
    return this.props.children;
  }
}

function Protected({ roles, children }: { roles?: Role[]; children: ReactNode }) {
  const { me, session, loading, error } = useAuth();
  const loc = useLocation();
  if (loading) return <Spinner text="Checking your session…" />;
  if (!session) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  if (!me) return <div className="mx-auto max-w-lg p-8"><ErrorState message={error ?? 'Could not load your profile.'} onRetry={() => window.location.reload()} /></div>;
  if (roles && !roles.includes(me.role)) return <Navigate to={homeFor(me.role)} replace />;
  return <>{children}</>;
}

export const homeFor = (r: Role) => (r === 'admin' ? '/app/admin' : r === 'staff' ? '/app/staff' : '/app/customer');

function Home() {
  const { me } = useAuth();
  return <Navigate to={me ? homeFor(me.role) : '/login'} replace />;
}

function SetupNeeded() {
  return (
    <div className="mx-auto max-w-xl p-8">
      <ErrorState message="Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (see .env.example and DEPLOYMENT.md), then restart." />
    </div>
  );
}

export default function App() {
  return (
    <Boundary>
      <Suspense fallback={<Spinner />}>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/login" element={supabaseConfigured ? <Login /> : <SetupNeeded />} />
          <Route path="/register" element={supabaseConfigured ? <Register /> : <SetupNeeded />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/app" element={<Protected><Layout /></Protected>}>
            <Route index element={<Home />} />
            <Route path="admin" element={<Protected roles={['admin']}><AdminDashboard /></Protected>} />
            <Route path="staff" element={<Protected roles={['admin', 'staff']}><StaffDashboard /></Protected>} />
            <Route path="customer" element={<Protected roles={['customer']}><CustomerDashboard /></Protected>} />
            <Route path="equipment" element={<EquipmentList />} />
            <Route path="equipment/:id" element={<EquipmentDetail />} />
            <Route path="bookings" element={<Protected roles={['admin', 'staff']}><Bookings /></Protected>} />
            <Route path="inspections" element={<Protected roles={['admin', 'staff']}><Inspections /></Protected>} />
            <Route path="inspections/:id" element={<InspectionPage />} />
            <Route path="repairs" element={<Protected roles={['admin', 'staff']}><Repairs /></Protected>} />
            <Route path="disputes" element={<Disputes />} />
            <Route path="disputes/:id" element={<DisputeDetail />} />
            <Route path="memory" element={<Protected roles={['admin', 'staff']}><MemoryEngine /></Protected>} />
            <Route path="users" element={<Protected roles={['admin']}><Users /></Protected>} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </Boundary>
  );
}
