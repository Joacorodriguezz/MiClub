import { createContext, useContext } from 'react';

/** La ficha se abre desde Deudores o desde Socios: a qué lista vuelve y cómo avisarle que algo cambió. */
export const ListContext = createContext<{ base: string; label: string; search: string; changed: () => void } | null>(null);

export function useList() {
  const list = useContext(ListContext);
  if (!list) throw new Error('Falta ListContext');
  return list;
}
