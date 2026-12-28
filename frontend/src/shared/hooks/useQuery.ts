import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/client';
import { isRetryable } from '../api/retry';

const text = (error: unknown) => (error instanceof Error ? error.message : 'Algo salió mal. Probá de nuevo.');

/**
 * Carga datos y los vuelve a pedir cuando cambia `key`. Con `key` null no pide nada.
 * Una respuesta vieja nunca pisa a una nueva.
 */
export function useQuery<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>) {
  const [state, setState] = useState<{ key: string | null; data: T | null; error: string; retryable: boolean }>({ key: null, data: null, error: '', retryable: true });
  const [version, setVersion] = useState(0);
  const loader = useRef(load);
  loader.current = load;

  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    loader.current(controller.signal).then(
      (data) => !controller.signal.aborted && setState({ key, data, error: '', retryable: true }),
      (error: unknown) => !controller.signal.aborted && setState((s) => ({
        key, data: s.key === key ? s.data : null, error: text(error),
        retryable: isRetryable(error instanceof ApiError ? error.status : undefined),
      })),
    );
    return () => controller.abort();
  }, [key, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const current = state.key === key;
  return {
    data: current ? state.data : null, error: current ? state.error : '', retryable: !current || state.retryable,
    loading: key !== null && !current, reload,
  };
}

/** Acción de escritura: evita el doble envío y guarda el error para mostrarlo. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  const run = useCallback(async (action: () => Promise<unknown>): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
      return true;
    } catch (e) {
      setError(text(e));
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);
  return { run, busy, error, setError };
}

/** Mientras llega la consulta nueva sigue mostrando la anterior: al filtrar, la lista no parpadea. */
export function useKept<T>(query: { data: T | null; error: string; retryable: boolean; loading: boolean; reload: () => void }) {
  const last = useRef<T | null>(null);
  if (query.data !== null) last.current = query.data;
  const stale = query.data === null && !query.error && last.current !== null;
  return { ...query, data: stale ? last.current : query.data, stale };
}
