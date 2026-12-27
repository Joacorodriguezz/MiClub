import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

/** Filtros en la dirección: se pueden compartir y al volver de una ficha siguen puestos. */
export function useFilters() {
  const [params, setParams] = useSearchParams();
  const set = (changes: Record<string, string>) => {
    // Se parte de la dirección y no de `params`: dos cambios seguidos, antes de volver a dibujar, no se pisan.
    const next = new URLSearchParams(window.location.search);
    for (const [name, value] of Object.entries(changes)) if (value) next.set(name, value); else next.delete(name);
    next.delete('socio');
    setParams(next, { replace: true });
  };
  // Lo escrito se ve al instante; la consulta espera a que se deje de tipear.
  const inUrl = params.get('buscar') ?? '';
  const [search, setSearch] = useState(inUrl);
  const written = useRef(inUrl);
  if (written.current !== inUrl) { written.current = inUrl; if (search.trim() !== inUrl) setSearch(inUrl); }
  useEffect(() => {
    const text = search.trim();
    if (text === written.current) return;
    const timer = setTimeout(() => { written.current = text; set({ buscar: text }); }, 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `set` cambia en cada dibujo y no afecta al tipeo.
  }, [search]);
  return { params, set, search, setSearch };
}

/** Teclado en la computadora: `/` busca, las flechas recorren la lista y abren cada ficha, espacio elige. */
export function useListKeys(enabled: boolean) {
  const navigate = useNavigate();
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      const pane = document.querySelector('.list-pane');
      if (!pane || document.querySelector('dialog[open]') || event.ctrlKey || event.metaKey || event.altKey) return;
      const input = pane.querySelector<HTMLInputElement>('.search input');
      const typing = target.matches('input:not([type=checkbox]), select, textarea');
      if (event.key === '/' && !typing) { event.preventDefault(); input?.focus(); return; }
      if (typing && target !== input) return;
      if (event.key === ' ' && target.matches('.person')) {
        event.preventDefault();
        target.closest('.entry')?.querySelector<HTMLInputElement>('.check input')?.click();
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      if (!pane.contains(target) && target !== document.body) return;
      const links = [...pane.querySelectorAll<HTMLAnchorElement>('.person')];
      const at = typing ? -1 : links.findIndex((a) => a.getAttribute('aria-current'));
      const link = links[Math.max(0, Math.min(links.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))];
      if (!link) return;
      event.preventDefault();
      link.focus();
      navigate(link.pathname + link.search, { replace: true });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled, navigate]);
}

/** Avisa cuando el final de la lista está por aparecer, para traer el tramo que sigue. */
export function useNearEnd(active: boolean, wide: boolean, onNear: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const callback = useRef(onNear);
  callback.current = onNear;
  useEffect(() => {
    const element = ref.current;
    if (!active || !element) return;
    const observer = new IntersectionObserver((entries) => { if (entries.at(-1)?.isIntersecting) callback.current(); },
      { root: wide ? element.closest('.list-pane') : null, rootMargin: '1200px' });
    observer.observe(element);
    return () => observer.disconnect();
  });
  return ref;
}
