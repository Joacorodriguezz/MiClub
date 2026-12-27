import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { clubTheme, contrast } from './theme.ts';

const hex = (v: number) => v.toString(16).padStart(2, '0');
const grid = (steps: number[]) => steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${hex(r)}${hex(g)}${hex(b)}`)));

function assertReadable(color: string, secondary: string | null) {
  const t = clubTheme(color, secondary)!;
  const pairs = [
    [t['--sobre-club']!, t['--club']!], ['#ffffff', t['--fuerte']!], [t['--fuerte']!, t['--tenue']!],
  ] as [string, string][];
  for (const [text, background] of pairs) {
    const ratio = contrast(text, background);
    assert.ok(ratio >= 4.5, `${color} con ${secondary}: ${text} sobre ${background} da ${ratio.toFixed(2)}`);
  }
}

test('cualquier color de club deja textos, botones y links legibles', () => {
  for (const color of grid([0, 32, 64, 96, 128, 160, 192, 224, 255])) assertReadable(color, null);
});

test('cualquier par de colores también', () => {
  const colors = grid([0, 90, 170, 255]);
  for (const color of colors) for (const secondary of colors) assertReadable(color, secondary);
});

test('respeta los colores elegidos y deriva el segundo si falta', () => {
  assert.equal(clubTheme('#ffd200')!['--club'], '#ffd200');
  assert.equal(clubTheme('#1638a8', '#d81f2a')!['--segundo'], '#d81f2a');
  // El segundo color no llega ni a los links ni al botón.
  assert.equal(clubTheme('#1638a8', '#d81f2a')!['--fuerte'], clubTheme('#1638a8')!['--fuerte']);
  assert.notEqual(clubTheme('#1638a8')!['--segundo'], '#1638a8');
});

test('no inventa nada si el color falta o es inválido', () => {
  assert.equal(clubTheme(null), null);
  assert.equal(clubTheme('red; background: url(x)'), null);
  assert.equal(clubTheme('#1638a8', 'url(x)')!['--segundo'], clubTheme('#1638a8')!['--segundo']);
});

test('los grises fijos de la base se leen sobre blanco y sobre el fondo suave', () => {
  const css = readFileSync(new URL('../../app/index.css', import.meta.url), 'utf8');
  const value = (name: string) => new RegExp(`${name}: (#[0-9a-f]{6});`).exec(css)![1]!;
  for (const text of ['--tinta', '--gris', '--error']) for (const background of ['#ffffff', value('--suelo')]) {
    assert.ok(contrast(value(text), background) >= 4.5, `${text} sobre ${background}`);
  }
  // El borde de un campo es lo que lo muestra: 3:1.
  assert.ok(contrast(value('--control'), '#ffffff') >= 3);
});
