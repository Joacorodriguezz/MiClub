import type { ReactNode } from 'react';

/** Lo que se muestra cuando una lista no tiene filas. Dice qué falta, sin ilustraciones. */
export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}
