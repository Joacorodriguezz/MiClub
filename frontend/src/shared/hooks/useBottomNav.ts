import { useLayoutEffect, useRef } from 'react';

/**
 * Alto real de la barra del pie en el celular. Con el texto agrandado pasa a dos renglones: lo que se apoya sobre ella
 * (`--pie` en el CSS) tiene que saberlo para no quedar tapado. En la computadora el menú va al costado y no aplica.
 */
export function useBottomNav() {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const nav = ref.current;
    if (!nav) return;
    const root = document.documentElement.style;
    const observer = new ResizeObserver(() => {
      if (getComputedStyle(nav).position === 'fixed') root.setProperty('--pie', `${nav.offsetHeight}px`);
      else root.removeProperty('--pie');
    });
    observer.observe(nav);
    return () => { observer.disconnect(); root.removeProperty('--pie'); };
  }, []);
  return ref;
}
