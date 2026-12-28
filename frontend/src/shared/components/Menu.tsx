import { useEffect, useRef, useState, type ReactNode } from 'react';

/** Acciones secundarias detrás de un botón. Se cierra al elegir una, con Escape o al tocar afuera. */
export function Menu({ label, name, link, children }: { label: string; name?: string; link?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => { if (!ref.current!.contains(event.target as Node)) setOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); button.current!.focus(); } };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div className="menu" ref={ref}>
      <button ref={button} type="button" className={link ? 'link' : 'secondary'} aria-expanded={open} onClick={() => setOpen(!open)}>{label}{name && <span className="sr"> {name}</span>}</button>
      {open && <div onClick={() => { setOpen(false); button.current!.focus(); }}>{children}</div>}
    </div>
  );
}
