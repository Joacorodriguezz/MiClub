import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useClub } from '../features/auth/AuthContext';
import { Notice } from '../shared/components/ui';

/** Vuelta de Mercado Pago después de autorizar. */
export function ConnectPage() {
  const { api } = useClub();
  const [params] = useSearchParams();
  const code = params.get('code');
  const state = params.get('state');
  const started = useRef(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(
    code && state ? null : { ok: false, text: 'No se completó la autorización en Mercado Pago.' },
  );
  useEffect(() => {
    // El código sirve una sola vez, y StrictMode monta dos veces.
    if (started.current || !code || !state) return;
    started.current = true;
    window.history.replaceState(null, '', window.location.pathname);
    api('/mercado-pago/callback', { method: 'POST', body: { code, state } }).then(
      () => setResult({ ok: true, text: 'Listo: los socios ya pueden pagar por link.' }),
      (error: unknown) => setResult({ ok: false, text: error instanceof Error ? error.message : 'No se pudo conectar.' }),
    );
  }, [api, code, state]);
  return (
    <>
      <h1>Mercado Pago</h1>
      {result ? <Notice kind={result.ok ? 'ok' : 'bad'}>{result.text}</Notice> : <p role="status">Conectando la cuenta…</p>}
      <p><Link to="/club">Ir a la configuración del club</Link></p>
    </>
  );
}
