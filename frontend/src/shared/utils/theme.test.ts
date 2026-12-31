import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { clubTheme, contrast, MICLUB } from './theme.ts';

const hex = (v: number) => v.toString(16).padStart(2, '0');
const grid = (steps: number[]) => steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${hex(r)}${hex(g)}${hex(b)}`)));

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const css = read('../../app/index.css');
const fixed = (name: string) => new RegExp(`${name}: (#[0-9a-f]{6});`).exec(css)![1]!;

/** Lo mismo que `color-mix(in srgb, …)` en el CSS. */
const blend = (a: string, b: string, amount: number) => `#${[1, 3, 5].map((i) => hex(Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - amount) + parseInt(b.slice(i, i + 2), 16) * amount))).join('')}`;

function assertReadable(color: string, secondary: string | null) {
  const t = clubTheme(color, secondary)! as Record<string, string>;
  const ink = fixed('--tinta');
  const check = (text: string, background: string, least: number, what: string) => {
    const ratio = contrast(text, background);
    assert.ok(ratio >= least, `${color} con ${secondary}, ${what}: ${text} sobre ${background} da ${ratio.toFixed(2)}`);
  };
  check(t['--sobre-club']!, t['--club']!, 4.5, 'encabezado y menú');
  check(t['--sobre-boton']!, t['--boton']!, 4.5, 'botón principal');
  for (const surface of ['#ffffff', t['--papel']!, t['--suelo']!]) {
    check(ink, surface, 7, 'tinta');
    for (const name of ['--fuerte', '--gris']) check(t[name]!, surface, 4.5, name);
    check(fixed('--error'), surface, 4.5, 'error');
    check(t['--control']!, surface, 3, 'borde de un campo, ícono o casilla');
  }
  // El tilde del sello, sobre su fondo. Y el botón se tiene que ver sobre el papel: por su relleno o por su borde.
  check(t['--fuerte']!, blend(t['--papel']!, color, 0.14), 3, 'sello');
  check(t['--filo']!, t['--papel']!, 2.8, 'borde del botón');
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
  // El segundo color es solo la franja: no llega ni a los links ni al botón.
  assert.equal(clubTheme('#1638a8', '#d81f2a')!['--fuerte'], clubTheme('#1638a8')!['--fuerte']);
  assert.notEqual(clubTheme('#1638a8')!['--segundo'], '#1638a8');
  // Dos colores casi iguales: la franja se tiene que ver.
  assert.equal(clubTheme('#1638a8', '#1739aa')!['--segundo'], '#ffffff');
});

test('no inventa nada si el color falta o es inválido', () => {
  assert.equal(clubTheme(null), null);
  assert.equal(clubTheme('red; background: url(x)'), null);
  assert.equal(clubTheme('#1638a8', 'url(x)')!['--segundo'], clubTheme('#1638a8')!['--segundo']);
});

test('el papel es casi blanco, y el de un club rojo es neutro', () => {
  for (const color of grid([0, 64, 128, 192, 255])) assert.ok(contrast(clubTheme(color)!['--papel']!, '#ffffff') < 1.12, color);
  for (const color of ['#c8102e', '#c8141c', '#e01020', '#6d1530']) for (const name of ['--papel', '--suelo', '--linea']) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(clubTheme(color)![name]!.slice(i, i + 2), 16)) as [number, number, number];
    assert.ok(r - Math.min(g, b) <= 8, `${name} de ${color} es rosado`);
  }
});

test('sin club va la paleta neutra, la misma que calcula el tema', () => {
  for (const [name, value] of Object.entries(clubTheme('#24282d')!)) assert.equal(fixed(name), value, name);
});

test('los colores de MiClub están en un solo lugar: el ícono de la pestaña usa los mismos', () => {
  const icon = read('../../../public/favicon.svg');
  assert.ok(icon.includes(MICLUB.color) && icon.includes(MICLUB.secondaryColor));
  assertReadable(MICLUB.color, MICLUB.secondaryColor);
});
