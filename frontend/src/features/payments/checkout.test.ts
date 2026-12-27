import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Payable } from '../../shared/types/api';
import { byPerson, payableLabel, returnedAs } from './checkout.ts';

const as = (query: string) => returnedAs(new URLSearchParams(query));

test('la dirección de vuelta nunca alcanza para dar un pago por acreditado', () => {
  assert.equal(as('volver=1&collection_status=approved&status=approved'), 'confirming');
  assert.equal(as('volver=1'), 'confirming');
  assert.equal(as('volver=1&status=algo-nuevo'), 'confirming');
});

test('distingue rechazado, pendiente y quien volvió sin pagar', () => {
  assert.equal(as('collection_status=rejected'), 'rejected');
  assert.equal(as('status=cancelled'), 'rejected');
  assert.equal(as('collection_status=in_process'), 'pending');
  assert.equal(as('status=pending'), 'pending');
  assert.equal(as('collection_status=null&status=null'), 'abandoned');
});

test('la cuota se nombra sin repetir a la persona ni el año en curso', () => {
  assert.equal(payableLabel('Fútbol 12/2026 (Camila)', 'Camila', '2026-12-27'), 'Fútbol, diciembre');
  assert.equal(payableLabel('Cuota social 03/2025 (Camila)', 'Camila', '2026-12-27'), 'Cuota social, marzo de 2025');
  assert.equal(payableLabel('Cuota 12/2026 (Ana, Beto)', null, '2026-12-27'), 'Cuota, diciembre (Ana, Beto)');
  assert.equal(payableLabel('Rifa', null), 'Rifa');
});

test('agrupa por persona, no por nombre, y deja al final lo de la familia', () => {
  const due = (id: string, person: Payable['person']): Payable => ({ id, person, concept: id, dueDate: '2026-12-10', overdue: true, outstandingCents: 1 });
  const groups = byPerson([due('a', null), due('b', { id: '1', name: 'Tomás' }), due('c', { id: '2', name: 'Tomás' }), due('d', { id: '1', name: 'Tomás' })]);
  assert.deepEqual(groups.map((g) => [g.name, g.dues.map((d) => d.id)]), [['Tomás', ['b', 'd']], ['Tomás', ['c']], ['De la familia', ['a']]]);
});
