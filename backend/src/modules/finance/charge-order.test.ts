import { describe, expect, it } from 'vitest';
import { compareCharges, type OrderableCharge } from './charge-order';

const at = (id: string, over: Partial<OrderableCharge>): OrderableCharge => ({
  id, dueDate: new Date('2026-04-10T00:00:00Z'), createdAt: new Date('2026-04-01T12:00:00Z'), concept: id, discipline: null, ...over,
});

describe('orden en que un pago cancela cargos', () => {
  it('vencimiento, luego cuota social, luego disciplinas por nombre, luego concepto', () => {
    const list = [
      at('z-futbol-ana', { discipline: { name: 'Fútbol' }, concept: 'Fútbol 04/2026 (Ana)' }),
      at('vencida-marzo', { dueDate: new Date('2026-03-10T00:00:00Z'), discipline: { name: 'Vóley' } }),
      at('hockey', { discipline: { name: 'Hockey' } }),
      at('social', { concept: 'Cuota social 04/2026' }),
      at('a-futbol-zoe', { discipline: { name: 'fútbol' }, concept: 'Fútbol 04/2026 (Zoe)' }),
      at('basquet', { discipline: { name: 'Básquet' } }),
    ];
    const ids = (shuffled: OrderableCharge[]) => [...shuffled].sort(compareCharges).map((c) => c.id);
    const expected = ['vencida-marzo', 'social', 'basquet', 'z-futbol-ana', 'a-futbol-zoe', 'hockey'];
    expect(ids(list)).toEqual(expected);
    expect(ids([...list].reverse())).toEqual(expected);
  });

  it('con todo igual, el desempate es siempre el mismo (alta y después id)', () => {
    const a = at('a', { createdAt: new Date('2026-04-01T12:00:00Z') });
    const b = at('b', { createdAt: new Date('2026-04-01T12:00:00Z') });
    expect([b, a].sort(compareCharges).map((c) => c.id)).toEqual(['a', 'b']);
  });
});
