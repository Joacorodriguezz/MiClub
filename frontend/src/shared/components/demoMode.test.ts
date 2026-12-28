import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchDemoMode } from './demoMode.ts';

const answer = (body: string, status = 200) => async () => new Response(body, { status });

test('la franja se muestra solo si el servidor dice que es la demo', async () => {
  assert.equal(await fetchDemoMode(answer('{"status":"ok","demo":true}')), true);
  assert.equal(await fetchDemoMode(answer('{"status":"ok","demo":false}')), false);
  assert.equal(await fetchDemoMode(answer('{"status":"ok"}')), false);
  assert.equal(await fetchDemoMode(answer('{"demo":true}', 503)), false);
  assert.equal(await fetchDemoMode(answer('<html>')), false);
  assert.equal(await fetchDemoMode(async () => { throw new Error('sin red'); }), false);
});
