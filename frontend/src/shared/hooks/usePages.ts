import { useCallback, useEffect, useRef, useState } from 'react';

const text = (error: unknown) => (error instanceof Error ? error.message : 'Algo salió mal. Probá de nuevo.');
const FIRST = 30;
const NEXT = 60;
const MOST = 200;

/**
 * Lista larga que se trae de a tramos. Mientras llega un filtro nuevo sigue mostrando lo anterior (`stale`), y una
 * respuesta vieja nunca pisa a una nueva. `next` arma los parámetros del tramo siguiente, o null si no hay más.
 */
export function usePages<P, T>({ key, load, items, next }: {
  key: string; load: (paging: string, signal: AbortSignal) => Promise<P>; items: (page: P) => T[]; next: (page: P, loaded: number) => string | null;
}) {
  const [state, setState] = useState<{ key: string; page: P; rows: T[] } | null>(null);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const latest = useRef({ load, items, next, state });
  latest.current = { load, items, next, state };
  const adding = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    adding.current?.abort();
    adding.current = null;
    // Al recargar después de una acción se conserva lo que ya estaba a la vista.
    const { state: previous, load: fetchPage } = latest.current;
    const size = previous?.key === key ? Math.min(MOST, Math.max(FIRST, previous.rows.length)) : FIRST;
    fetchPage(`limit=${size}`, controller.signal).then(
      (page) => { if (!controller.signal.aborted) { setError(''); setState({ key, page, rows: latest.current.items(page) }); } },
      (e: unknown) => { if (!controller.signal.aborted) setError(text(e)); },
    );
    return () => controller.abort();
  }, [key, version]);
  useEffect(() => () => adding.current?.abort(), []);

  const paging = state?.key === key ? next(state.page, state.rows.length) : null;
  const more = useCallback(() => {
    if (paging === null || adding.current) return;
    const controller = new AbortController();
    adding.current = controller;
    latest.current.load(`limit=${NEXT}&${paging}`, controller.signal).then(
      (page) => { if (!controller.signal.aborted) { setError(''); setState((s) => (s?.key === key ? { key, page, rows: [...s.rows, ...latest.current.items(page)] } : s)); } },
      (e: unknown) => { if (!controller.signal.aborted) setError(text(e)); },
    ).finally(() => { if (adding.current === controller) adding.current = null; });
  }, [key, paging]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { page: state?.page ?? null, rows: state?.rows ?? [], error, stale: state !== null && state.key !== key, hasMore: paging !== null, more, reload };
}
