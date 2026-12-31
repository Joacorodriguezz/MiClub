import { useEffect, useState } from 'react';
import { Notice } from './ui';

/** Dibuja un código QR. El generador se descarga aparte: casi ninguna pantalla lo necesita. */
export function Qr({ text, label }: { text: string; label: string }) {
  const [drawn, setDrawn] = useState<{ size: number; path: string } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    import('../../features/libreta/qr').then(({ qrPath }) => { if (current) setDrawn(qrPath(text)); }, () => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [text]);
  if (failed) return <Notice>No se pudo dibujar el código. Revisá la conexión y volvé a entrar.</Notice>;
  return (
    <div className="qr">
      {drawn && <svg viewBox={`-3 -3 ${drawn.size + 6} ${drawn.size + 6}`} role="img" aria-label={label} shapeRendering="crispEdges"><path d={drawn.path} fill="#000" /></svg>}
    </div>
  );
}
