import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { CloseIcon } from './icons';

/**
 * Ventana sobre la pantalla. Usa <dialog>: el navegador encierra el foco, cierra con Escape y
 * devuelve el foco al botón que la abrió. Tocar afuera no la cierra, para no perder lo escrito.
 */
export function Dialog({ title, small, onClose, children }: { title: string; small?: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    // En el celular no se enfoca el campo: el teclado taparía la ventana al abrirse.
    if (window.matchMedia('(pointer: fine)').matches) {
      dialog.querySelector<HTMLElement>('.dialog-body :is(input:not([type=radio], [type=checkbox]), select, textarea)')?.focus();
    }
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} className={small ? 'small' : undefined} aria-labelledby={id}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClose={(event) => { if (event.currentTarget.isConnected && !event.currentTarget.open) onClose(); }}>
      <header className="dialog-head">
        <h2 id={id}>{title}</h2>
        <button type="button" onClick={onClose}><CloseIcon /><span className="sr">Cerrar</span></button>
      </header>
      <div className="dialog-body">{children}</div>
    </dialog>
  );
}

/** Botón que pide confirmación y explica la consecuencia antes de actuar. */
export function Confirm({ label, title, question, disabled, onConfirm }: {
  label: string; title: string; question: string; disabled?: boolean; onConfirm: () => void;
}) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button type="button" className="link" disabled={disabled} onClick={() => setAsking(true)}>{label}</button>
      {asking && (
        <Dialog small title={title} onClose={() => setAsking(false)}>
          <p>{question}</p>
          <div className="dialog-actions">
            <button type="button" className="secondary" onClick={() => setAsking(false)}>Cancelar</button>
            <button type="button" className="danger" onClick={() => { setAsking(false); onConfirm(); }}>{label}</button>
          </div>
        </Dialog>
      )}
    </>
  );
}
