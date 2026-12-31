import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PaymentNotice } from '../../shared/types/api';
import { byReason, canRefund, whatHappened } from './notices.ts';

const match = { family: { id: 'f', name: 'Ibarra' }, amountCents: 100_00, paymentId: 'p', reversed: false, paidAt: '2026-12-28T12:00:00Z', surplus: true };
const notice = (over: Partial<PaymentNotice>): PaymentNotice =>
  ({ id: 'n', resourceId: '1', topic: 'payment', receivedAt: '2026-12-28T12:00:00Z', reason: 'not-found', paymentStatus: null, refundedCents: null, match: null, ...over });

test('separa por motivo, los repetidos primero, y no muestra motivos vacíos', () => {
  const groups = byReason({ provider: 'x', providerName: 'Mercado Pago', providerAccountId: '9', count: 3, notices: [notice({ id: 'a' }), notice({ id: 'b', reason: 'duplicate' }), notice({ id: 'c' })] });
  assert.deepEqual(groups.map((g) => [g.reason, g.notices.map((n) => n.id)]), [['duplicate', ['b']], ['not-found', ['a', 'c']]]);
  assert.match(groups[1]!.help, /Mercado Pago/);
});

test('sin dato del medio de cobro no supone que fue un pago', () => {
  assert.equal(whatHappened(notice({})), 'No se sabe si fue un pago o una devolución');
  assert.equal(whatHappened(notice({ match })), 'No se sabe si fue un pago o una devolución');
  assert.match(whatHappened(notice({ paymentStatus: 'PARTIAL_REFUND', refundedCents: 50_00 })), /Se devolvió una parte: \$\s50/);
  assert.equal(whatHappened(notice({ paymentStatus: 'REVERSED', match: { ...match, reversed: true } })), 'Pago devuelto, ya registrado');
});

test('la devolución se ofrece solo con un pago cargado, en pie y devuelto entero', () => {
  assert.equal(canRefund(notice({ match })), true);
  assert.equal(canRefund(notice({})), false);
  assert.equal(canRefund(notice({ match: { ...match, paymentId: null } })), false);
  assert.equal(canRefund(notice({ match: { ...match, reversed: true } })), false);
  assert.equal(canRefund(notice({ match, paymentStatus: 'PARTIAL_REFUND', refundedCents: 1 })), false);
  assert.equal(canRefund(notice({ reason: 'duplicate', match })), true);
  assert.equal(canRefund(notice({ reason: 'duplicate', match: { ...match, surplus: false } })), false);
});
