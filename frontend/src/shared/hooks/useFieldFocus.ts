import { useEffect, useRef } from 'react';

/**
 * Lleva el foco al campo que hay que completar (el primero vacío o, si no hay, el último) cada vez que cambia `when`.
 * Vacío: no lo mueve. Hace falta porque el botón se desactiva al enviar y el foco se pierde.
 */
export function useFieldFocus(when: string) {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!when) return;
    const fields = [...(form.current?.querySelectorAll<HTMLInputElement>('input:not([type=checkbox])') ?? [])];
    (fields.find((f) => !f.value) ?? fields.at(-1))?.focus();
  }, [when]);
  return form;
}
