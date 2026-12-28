import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useClub } from '../features/auth/AuthContext';
import { useOpenCheckouts } from '../features/payments/useOpenCheckouts';
import { PageHeader } from '../shared/components/layout';
import { Loading, Notice } from '../shared/components/ui';

/** Vuelta del medio de cobro después de autorizar. */
export function ConnectPage() {
  const { api } = useClub();
  const [params] = useSearchParams();
  const code = params.get('code');
  const state = params.get('state');
  const started = useRef(false);
  const { guard, dialog } = useOpenCheckouts({ title: 'Cambiar de cuenta', action: 'Cambiar igual' });
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(
    code && state ? null : { ok: false, text: 'No se completó la autorización.' },
  );
  useEffect(() => {
    // El código sirve una sola vez, y StrictMode monta dos veces.
    if (started.current || !code || !state) return;
    started.current = true;
    window.history.replaceState(null, '', window.location.pathname);
    guard((q) => api<unknown>(`/payment-methods/callback${q}`, { method: 'POST', body: { code, state } }).then(() => true)).then(
      (done) => setResult(done ? { ok: true, text: 'Listo: los socios ya pueden pagar desde la app y con el link.' } : { ok: false, text: 'No se cambió nada: el club sigue con la cuenta que tenía.' }),
      (error: unknown) => setResult({ ok: false, text: error instanceof Error ? error.message : 'No se pudo conectar.' }),
    );
  }, [api, code, state, guard]);
  return (
    <>
      <PageHeader title="Conectar un medio de cobro" />
      {result ? <Notice kind={result.ok ? 'ok' : 'bad'}>{result.text}</Notice> : <><p>Conectando la cuenta…</p><Loading label="Conectando la cuenta…" /></>}
      {dialog}
      {result && <div className="row"><Link className="button" to="/">Ir al inicio</Link><Link className="button secondary" to="/club/cobro">Ver el medio de cobro</Link></div>}
    </>
  );
}
