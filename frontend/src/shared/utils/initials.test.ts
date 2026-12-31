import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initials } from './initials.ts';

test('las iniciales salen de lo que distingue al club', () => {
  for (const [name, expected] of [
    ['Club Deportivo Gran Sur', 'GS'], ['Club Náutico Lago Azul', 'LA'], ['Unión La Loma', 'UL'], ['Juventud del Bajo', 'JB'],
    ['Club Atlético Los Alerces', 'LA'], ['Sportivo El Ceibal', 'EC'], ['Club Alumni', 'CA'], ['Club Social y Deportivo', 'CS'],
    ['Ñandú', 'Ñ'], ['9 de Julio', '9J'], ['  «Águilas»  ', 'Á'], ['', ''], ['🏐', ''],
  ] as const) assert.equal(initials(name), expected, name);
});
