import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const SRC = join(import.meta.dirname, '../..');
const guides = readFileSync(join(import.meta.dirname, 'guides.tsx'), 'utf8');
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((f) =>
  f.isDirectory() ? files(join(dir, f.name)) : f.name.endsWith('.tsx') && !f.name.startsWith('guides') ? [readFileSync(join(dir, f.name), 'utf8')] : []);
const screens = files(SRC).join('\n');

test('la guía nombra botones y pantallas que existen', () => {
  const names = [...guides.matchAll(/<b>([^<]+)<\/b>/g), ...guides.matchAll(/(?:En|en|con|tocá|Tocá) «([^»]+)»/g)].map((m) => m[1]!);
  assert.ok(names.length > 10);
  for (const name of names) assert.ok(screens.includes(name), `no hay ninguna pantalla que diga «${name}»`);
});

test('cada guía lleva a una pantalla de la app', () => {
  const app = readFileSync(join(SRC, 'app/AdminApp.tsx'), 'utf8');
  for (const [, to] of guides.matchAll(/action: \{ to: '\/([a-z/]+)'/g)) assert.match(app, new RegExp(`path="${to}[/"]`));
});

test('no habla de facturas ni nombra un medio de cobro', () => {
  assert.doesNotMatch(guides, /factura|Mercado Pago|saldo a favor/i);
});
