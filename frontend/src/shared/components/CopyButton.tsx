import { useState } from 'react';

/** Copia un dato y lo confirma en el mismo botón. Sin permiso para copiar, avisa que hay que hacerlo a mano. */
export function CopyButton({ value, label }: { value: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <button type="button" className="secondary" aria-label={state === 'idle' ? `Copiar ${label}` : undefined} aria-live="polite" onClick={() => {
      // Sin https el navegador no ofrece el portapapeles.
      const copy = navigator.clipboard ? navigator.clipboard.writeText(value) : Promise.reject(new Error('sin portapapeles'));
      void copy.then(() => setState('copied'), () => setState('failed'));
    }}>{state === 'copied' ? 'Copiado' : state === 'failed' ? 'Copialo a mano' : 'Copiar'}</button>
  );
}
