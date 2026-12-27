import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

/** Filtros en la dirección: se pueden compartir y al volver de una ficha siguen puestos. */
export function useFilters() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const set = (changes: Record<string, string>) => {
    // Se parte de la dirección y no de `params`: dos cambios seguidos, antes de volver a dibujar, no se pisan.
    const next = new URLSearchParams(window.location.search);
    for (const [name, value] of Object.entries(changes)) if (value) next.set(name, value); else next.delete(name);
    // La búsqueda espera a que se deje de tipear: si mientras tanto se abrió una ficha, no hay que cerrarla.
    void navigate({ pathname: window.location.pathname, search: next.toString() }, { replace: true });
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

/** Teclado: `/` va al buscador, las flechas recorren los renglones, Enter abre y espacio elige. */
export function useListKeys() {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      const list = document.querySelector<HTMLElement>('.list-pane');
      if (!list || list.offsetParent === null || document.querySelector('dialog[open]') || event.ctrlKey || event.metaKey || event.altKey) return;
      const input = list.querySelector<HTMLInputElement>('input[type=search]');
      const typing = target.matches('input:not([type=checkbox]), select, textarea');
      if (event.key === '/' && !typing) { event.preventDefault(); input?.focus(); return; }
      if (typing && target !== input) return;
      if (event.key === ' ' && target.matches('.open')) {
        event.preventDefault();
        target.closest('tr')?.querySelector<HTMLInputElement>('.check input')?.click();
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      if (!list.contains(target) && target !== document.body) return;
      const links = [...list.querySelectorAll<HTMLElement>('.open')];
      const row = target.closest('tr');
      const at = links.findIndex((a) => a === target || (row !== null && a.closest('tr') === row));
      const next = links[Math.max(0, Math.min(links.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))];
      if (!next) return;
      event.preventDefault();
      next.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** Avisa cuando el final de la lista está por aparecer, para traer el tramo que sigue. */
export function useNearEnd(active: boolean, onNear: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const callback = useRef(onNear);
  callback.current = onNear;
  useEffect(() => {
    const element = ref.current;
    if (!active || !element) return;
    const observer = new IntersectionObserver((entries) => { if (entries.at(-1)?.isIntersecting) callback.current(); }, { rootMargin: '1200px' });
    observer.observe(element);
    return () => observer.disconnect();
  });
  return ref;
}
