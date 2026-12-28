import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { readSentryDsn } from '../features/observability/dsn';
import { App } from './App';
import { ErrorBoundary } from './ErrorBoundary';
import './index.css';
import { DemoBanner } from '../shared/components/DemoBanner';

const root = document.getElementById('root');
if (!root) {
  throw new Error('No se encontró #root');
}

// Sentry se descarga aparte y solo si hay DSN: no demora la página de pago.
const sentry = readSentryDsn(import.meta.env.VITE_SENTRY_DSN)
  ? import('../features/observability/sentry').then((module) => (module.initSentry() ? module : null)).catch(() => null)
  : Promise.resolve(null);

createRoot(root).render(
  <StrictMode>
    <DemoBanner />
    <ErrorBoundary onError={(error) => void sentry.then((module) => module?.captureException(error))}>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
