import assert from 'node:assert/strict';
import { test } from 'node:test';
import { afterPayment, day, parsePesos, parseTransfers, pesos, today, paidThrough } from './format.ts';

test('muestra centavos exactos y saldos negativos', () => {
  assert.equal(pesos(1), '$\u00a00,01');
  assert.equal(pesos(-1_500_050), '-$\u00a015.000,50');
  assert.equal(pesos(1_500_000), '$\u00a015.000');
  assert.equal(pesos(Number.MAX_SAFE_INTEGER), '$\u00a090.071.992.547.409,91');
});

test('lee montos en formato argentino y rechaza los ambiguos', () => {
  assert.equal(parsePesos('15.000'), 1_500_000);
  assert.equal(parsePesos('$ 1.234,5'), 123_450);
  assert.equal(parsePesos('0,07'), 7);
  for (const bad of ['', '15.50', '1,234.50', '-5', 'abc', '1,234']) assert.equal(parsePesos(bad), null, bad);
});

test('las fechas no se corren de día', () => {
  assert.equal(day('2026-08-01'), '01/08/2026');
  assert.equal(today(new Date('2026-08-01T01:00:00Z')), '2026-07-31');
});

test('lee movimientos pegados e informa las líneas que no entiende', () => {
  assert.deepEqual(parseTransfers('1/8/2026;TRANSF DE J PEREZ;15.000,00;ABC\n\nFecha;Detalle;Importe\n02/08/2026\tGOMEZ\t900'), {
    transfers: [
      { occurredOn: '2026-08-01', description: 'TRANSF DE J PEREZ', amountCents: 1_500_000, externalReference: 'ABC' },
      { occurredOn: '2026-08-02', description: 'GOMEZ', amountCents: 90_000 },
    ],
    invalidLines: [3],
  });
});

test('la vista previa de un pago separa lo que falta de lo que sobra', () => {
  assert.deepEqual(afterPayment(4_500_000, 0, 1_500_000), { debtCents: 3_000_000, creditCents: 0 });
  assert.deepEqual(afterPayment(1_500_000, 0, 1_500_000), { debtCents: 0, creditCents: 0 });
  assert.deepEqual(afterPayment(1_000_000, 50_000, 1_500_000), { debtCents: 0, creditCents: 550_000 });
});

test('dice por dónde entró un pago con el nombre del medio que manda la API', () => {
  assert.equal(paidThrough({ method: 'CASH', providerName: null }), 'Efectivo');
  assert.equal(paidThrough({ method: 'TRANSFER', providerName: null }), 'Transferencia');
  assert.equal(paidThrough({ method: 'MERCADO_PAGO', providerName: 'Mercado Pago' }), 'App, con Mercado Pago');
  assert.equal(paidThrough({ method: 'ONLINE', providerName: 'Otra billetera' }), 'App, con Otra billetera');
  assert.equal(paidThrough({ method: 'ONLINE', providerName: null }), 'App');
});
