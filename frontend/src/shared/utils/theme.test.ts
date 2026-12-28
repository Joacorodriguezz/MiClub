import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clubTheme, contrast } from './theme.ts';

test('cualquier color de club deja textos, botones y links legibles', () => {
  const steps = [0, 32, 64, 96, 128, 160, 192, 224, 255].map((v) => v.toString(16).padStart(2, '0'));
  for (const r of steps) for (const g of steps) for (const b of steps) {
    const color = `#${r}${g}${b}`;
    const t = clubTheme(color)!;
    const pairs = [
      ['--sobre', '--cancha'], ['--sobre', '--boton-oscuro'], ['--accion', '--cal'], ['--gris', '--cal'], ['--tinta', '--tinte'],
    ] as const;
    for (const [text, background] of pairs) {
      const ratio = contrast(t[text]!, t[background]!);
      assert.ok(ratio >= 4.5, `${color}: ${text} sobre ${background} da ${ratio.toFixed(2)}`);
    }
  }
});

test('respeta el color elegido y no lo inventa si falta o es inválido', () => {
  assert.equal(clubTheme('#ffd200')!['--cancha'], '#ffd200');
  assert.equal(clubTheme('#123f8c')!['--cancha'], '#123f8c');
  assert.equal(clubTheme(null), null);
  assert.equal(clubTheme('red; background: url(x)'), null);
});
