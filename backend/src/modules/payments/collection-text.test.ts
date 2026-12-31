import { describe, expect, it } from 'vitest';
import { collectionText, type NoticePerson } from './collection-text';

const who = (firstName: string, born: string | null, titular = false): NoticePerson =>
  ({ id: firstName, firstName, birthDate: born === null ? null : new Date(`${born}T00:00:00.000Z`), titular });
const text = (people: NoticePerson[], link: string | null = null) => collectionText({ club: 'Club Uno', people, amount: '$ 100', link, today: '2026-12-31' });

describe('texto del aviso', () => {
  it('le habla al socio cuando está solo', () => {
    expect(text([who('Juan', '1990-01-01')])).toBe('¡Hola, Juan! Te escribimos de Club Uno. Tenés un saldo pendiente de $ 100.');
    expect(text([who('Juan', null)], 'https://x')).toBe('¡Hola, Juan! Te escribimos de Club Uno. Tenés un saldo pendiente de $ 100. Podés ver el detalle y pagar acá: https://x');
  });

  it('si comparten la cuenta, le habla al adulto responsable y nombra a todos', () => {
    expect(text([who('Marcela', '1985-01-01'), who('Tomás', '2014-01-01'), who('Ana', '2016-01-01')]))
      .toBe('¡Hola, Marcela! Te escribimos de Club Uno. La cuenta de Marcela, Tomás y Ana tiene un saldo pendiente de $ 100.');
    expect(text([who('Marcela', '1985-01-01', true), who('Hugo', '1980-01-01')])).toMatch(/^¡Hola, Marcela! .*Marcela y Hugo/);
  });

  it('a un menor no le reclama: saluda sin nombre y dice de quién es la deuda', () => {
    expect(text([who('Tomás', '2014-01-01')])).toBe('¡Hola! Te escribimos de Club Uno. Tomás tiene un saldo pendiente de $ 100.');
    expect(text([who('Tomás', '2014-01-01'), who('Ana', '2016-01-01')])).toMatch(/^¡Hola! .*La cuenta de Tomás y Ana tiene/);
  });

  it('nunca dice «familia»', () => {
    for (const people of [[], [who('Juan', '1990-01-01')], [who('Juan', '1990-01-01'), who('Ana', '2016-01-01')]]) expect(text(people)).not.toMatch(/familia/i);
  });
});
