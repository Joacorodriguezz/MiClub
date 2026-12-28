import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fetchDemoMode } from './demoMode';
import './demo-banner.css';

/** Aviso de la demo, en todas las pantallas (también ingreso, registro y pago). */
export function DemoBanner() {
  const [demo, setDemo] = useState(false);
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    void fetchDemoMode().then(setDemo);
  }, []);
  useLayoutEffect(() => {
    // Su alto real (`--franja` en el CSS) se lo descuentan las pantallas de alto completo y lo que se pega arriba.
    const banner = ref.current;
    if (!banner) return;
    const root = document.documentElement.style;
    const observer = new ResizeObserver(() => {
      root.setProperty('--franja', `${banner.offsetHeight}px`);
      // Con la letra agrandada ocupa varios renglones: pegado arriba le sacaría demasiado lugar al contenido.
      banner.classList.toggle('tall', banner.offsetHeight > window.innerHeight / 10);
    });
    observer.observe(banner);
    return () => { observer.disconnect(); root.removeProperty('--franja'); };
  }, [demo]);
  if (!demo) return null;
  return <p ref={ref} className="demo-banner" role="note">Demo: datos inventados, no se cobra nada</p>;
}
