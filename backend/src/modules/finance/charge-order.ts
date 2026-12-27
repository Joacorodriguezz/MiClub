/**
 * Orden en que un pago cancela cargos (FIFO con un orden fijo y escrito). Cuando un pago no alcanza para todo, el
 * reparto no puede depender de un id aleatorio: dos cuotas de la misma familia que vencen el mismo día se cancelan
 * siempre en este orden:
 *
 *  0. Primero las cuotas (y los cargos sueltos) y recién después los recargos por mora. Si el recargo fuera antes,
 *     el pago siguiente dejaría corta la cuota nueva y un solo atraso generaría recargos todos los meses.
 *  1. Vencimiento: el más viejo primero.
 *  2. La cuota social (sin disciplina) antes que las de las disciplinas.
 *  3. Las disciplinas por nombre, sin distinguir mayúsculas ni tildes (orden del español).
 *  4. El concepto (lleva el nombre del socio): dos socios en la misma disciplina quedan en orden alfabético.
 *  5. Fecha de alta del cargo y, por último, el id (solo para que el desempate sea siempre el mismo).
 */
export interface OrderableCharge {
  id: string;
  type: string;
  dueDate: Date;
  createdAt: Date;
  concept: string;
  /** Null en la cuota social y en los cargos sueltos. */
  discipline: { name: string } | null;
}

const BASE = { sensitivity: 'base' } as const;

export function compareCharges(a: OrderableCharge, b: OrderableCharge): number {
  return (
    Number(a.type === 'LATE_FEE') - Number(b.type === 'LATE_FEE')
    || a.dueDate.getTime() - b.dueDate.getTime()
    || (a.discipline === null ? 0 : 1) - (b.discipline === null ? 0 : 1)
    || (a.discipline?.name ?? '').localeCompare(b.discipline?.name ?? '', 'es', BASE)
    || a.concept.localeCompare(b.concept, 'es', BASE)
    || a.createdAt.getTime() - b.createdAt.getTime()
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}
