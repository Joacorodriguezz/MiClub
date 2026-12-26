import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ErrorBoundary, initSentry } from '../features/observability/sentry';
import { Notice } from '../shared/components';
import { App } from './App';
import './tokens.css';
import '../shared/components/components.css';
import './index.css';

const root = document.getElementById('root');
if (!root) {
  throw new Error('No se encontró #root');
}

const app = <App />;

createRoot(root).render(
  <StrictMode>
    {initSentry() ? (
      <ErrorBoundary fallback={<Notice>No se pudo mostrar la pantalla.</Notice>} showDialog={false}>
        {app}
      </ErrorBoundary>
    ) : (
      app
    )}
  </StrictMode>,
);
