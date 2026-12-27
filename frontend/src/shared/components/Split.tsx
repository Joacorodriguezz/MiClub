import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Outlet } from 'react-router-dom';

/**
 * Lista y ficha, una por vez. La lista queda montada y escondida: al volver conserva los filtros, la pestaña, lo elegido,
 * los renglones ya cargados y la posición, con el foco en el que se había abierto.
 */
export function Split({ openId, children }: { openId: string | null; children: ReactNode }) {
  const detail = useRef<HTMLElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const top = useRef(0);
  const last = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (openId) return;
    const remember = () => { top.current = window.scrollY; };
    window.addEventListener('scroll', remember, { passive: true });
    return () => window.removeEventListener('scroll', remember);
  }, [openId]);
  useLayoutEffect(() => {
    const before = last.current;
    last.current = openId;
    if (openId) {
      window.scrollTo(0, 0);
      if (before !== openId) detail.current!.focus({ preventScroll: true });
    } else if (before) {
      window.scrollTo(0, top.current);
      root.current!.querySelector<HTMLElement>(`[data-id="${CSS.escape(before)}"]`)?.focus({ preventScroll: true });
    }
  }, [openId]);
  return (
    <div ref={root} className={openId ? 'split open' : 'split'}>
      <div className="list-pane page">{children}</div>
      <section className="detail-pane page" ref={detail} tabIndex={-1} aria-label="Ficha">{openId && <Outlet />}</section>
    </div>
  );
}
