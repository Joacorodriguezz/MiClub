import { lazy, Suspense } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { Loading } from '../shared/components/ui';
import { PayPage } from '../pages/PayPage';
import { SimulatedPayPage } from '../pages/SimulatedPayPage';

// La administración se descarga aparte: quien paga desde el celular no la necesita.
const AdminApp = lazy(() => import('./AdminApp'));

export function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<main className="narrow"><Loading /></main>}>
        <Routes>
          <Route path="/pagar/:token" element={<PayPage />} />
          <Route path="/pago-simulado" element={<SimulatedPayPage />} />
          <Route path="*" element={<AdminApp />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
