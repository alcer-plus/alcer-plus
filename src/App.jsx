import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';

// Code-splitting por ruta: el cliente (/) no descarga código de /caja ni /admin
const ClienteApp = lazy(() => import('./pages/ClienteApp'));
const CajaApp = lazy(() => import('./pages/CajaApp'));
const AdminApp = lazy(() => import('./pages/AdminApp'));
const AutorizarTutorPage = lazy(() => import('./pages/AutorizarTutorPage'));
const BajaEmailsPage = lazy(() => import('./pages/BajaEmailsPage'));

function Loader() {
  return (
    <div style={{ minHeight: '100dvh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ textAlign: 'center' }}>
        <div className="spinner" />
        <p style={{ color: 'var(--text-muted)', fontWeight: 600 }}>Cargando Alcer+...</p>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <Suspense fallback={<Loader />}>
      <Routes>
        <Route path="/" element={<ClienteApp />} />
        <Route path="/caja" element={<CajaApp />} />
        <Route path="/admin" element={<AdminApp />} />
        <Route path="/autorizar-tutor" element={<AutorizarTutorPage />} />
        <Route path="/baja-emails" element={<BajaEmailsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}
