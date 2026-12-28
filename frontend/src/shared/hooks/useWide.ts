import { useSyncExternalStore } from 'react';

// Mismo corte que admin.css.
const query = window.matchMedia('(min-width: 1000px)');
const subscribe = (notify: () => void) => {
  query.addEventListener('change', notify);
  return () => query.removeEventListener('change', notify);
};

/** Pantalla ancha: la lista y la ficha se ven a la vez. */
export const useWide = () => useSyncExternalStore(subscribe, () => query.matches);
