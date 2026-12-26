import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router-dom';
import { LoginPage } from '../pages/LoginPage';
import { StatusPage } from '../pages/StatusPage';
import { Notice } from '../shared/components';

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<LoginPage />} />
        <Route path="/estado" element={<StatusPage />} />
        <Route path="/ingresar" element={<Navigate to="/" replace />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </BrowserRouter>
  );
}

function NotFound() {
  return (
    <main className="page">
      <h1 className="brand">MiClub</h1>
      <Notice>Esta página no existe.</Notice>
      <p>
        <Link to="/">Volver al inicio</Link>
      </p>
    </main>
  );
}
