import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchSupportContact } from './support.ts';

const answer = (status: number, body: unknown) => {
  globalThis.fetch = async () => new Response(JSON.stringify(body), { status });
};

test('el contacto sale de la configuración; sin él o sin respuesta no se inventa uno', async () => {
  answer(200, { contact: 'soporte@ejemplo.test', message: 'Escribí a soporte@ejemplo.test.' });
  assert.equal(await fetchSupportContact(), 'soporte@ejemplo.test');
  answer(200, { contact: null, message: 'Pedile ayuda al administrador de tu club.' });
  assert.equal(await fetchSupportContact(), null);
  answer(503, {});
  assert.equal(await fetchSupportContact(), null);
  globalThis.fetch = async () => { throw new TypeError('sin red'); };
  assert.equal(await fetchSupportContact(), null);
});
