let entering = false;

/** Se acaba de ingresar: la próxima pantalla recibe el foco. Sin esto queda en la nada, porque el formulario ya no está. */
export const markEntry = () => { entering = true; };

/** `ref` del contenido principal. Solo mueve el foco justo después de ingresar, no al abrir o recargar la página. */
export function focusOnEntry(main: HTMLElement | null) {
  if (!main || !entering) return;
  entering = false;
  main.focus({ preventScroll: true });
}
