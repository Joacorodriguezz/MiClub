// node docs/design/direcciones/fuente/armar.mjs
// Junta datos, estilos, código y tipografías en un HTML por dirección, sin pedidos a la red.
import { readFileSync as leer, writeFileSync } from 'node:fs';
const aqui = new URL('./', import.meta.url), t = f => leer(new URL(f, aqui), 'utf8');
const F = {
  'A-camiseta': [['Saira', 'saira', '400 900', '50% 100%']],
  'B-libreta': [['Grenze', 'grenze', '700'], ['Chivo', 'chivo', '400 800']],
  'C-tribuna': [['Encode Sans', 'encode-sans', '400 900', '75% 125%']],
};
for (const [n, fuentes] of Object.entries(F)) {
  const caras = fuentes.map(([fam, f, w, s]) => `@font-face{font-family:"${fam}";src:url(data:font/woff2;base64,${leer(new URL(`fuentes/${f}.woff2`, aqui)).toString('base64')}) format("woff2");font-weight:${w};${s ? `font-stretch:${s};` : ''}font-display:swap}`).join('\n');
  const html = `<!doctype html>
<html lang="es-AR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MiClub</title>
<style>${caras}
${t('comun.css')}${t(n + '.css')}</style></head><body><script>
const QRS=${t('qr.json')};
${t('comun.js')}${t(n + '.js')}</script></body></html>`;
  writeFileSync(new URL(`../${n}.html`, aqui), html);
  console.log(n, Math.round(html.length / 1024) + ' kB');
}
