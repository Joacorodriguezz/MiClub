import { useEffect, useState } from 'react';
import { fetchDemoMode } from './demoMode';
import './demo-banner.css';

/** Franja fija de la demo, en todas las pantallas (también ingreso, registro y pago). */
export function DemoBanner() {
  const [demo, setDemo] = useState(false);
  useEffect(() => {
    void fetchDemoMode().then(setDemo);
  }, []);
  useEffect(() => {
    // La clase hace lugar para la franja sin tocar los estilos de cada pantalla.
    document.documentElement.classList.toggle('is-demo', demo);
  }, [demo]);
  if (!demo) return null;
  return <p className="demo-banner" role="note">DEMO: datos inventados, no se cobra nada</p>;
}
