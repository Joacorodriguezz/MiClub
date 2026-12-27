import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Outlet } from 'react-router-dom';

/**
 * Lista y ficha. En la computadora se ven a la vez; en el celular, una por vez: la lista queda montada y escondida,
 * así al volver está en el mismo lugar y con el foco en la fila que se había abierto.
 */
export function Split({ openId, list, empty, className = '' }: { openId: string | null; list: ReactNode; empty: string; className?: string }) {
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
    if (getComputedStyle(root.current!).display === 'grid') {
      detail.current!.scrollTop = 0;
      return;
    }
    if (openId) {
      window.scrollTo(0, 0);
      if (before !== openId) detail.current!.focus({ preventScroll: true });
    } else if (before) {
      window.scrollTo(0, top.current);
      root.current!.querySelector<HTMLElement>(`[data-id="${CSS.escape(before)}"]`)?.focus({ preventScroll: true });
    }
  }, [openId]);
  return (
    <div ref={root} className={`split${openId ? ' open' : ''}${className && ` ${className}`}`}>
      <div className="list-pane">{list}</div>
      <section className="detail-pane" ref={detail} tabIndex={-1} aria-label="Ficha">
        {openId ? <Outlet /> : <div className="pick"><p>{empty}</p></div>}
      </section>
    </div>
  );
}
