// node docs/design/direcciones/fuente/b2/armar.mjs  -> docs/design/direcciones/B2-libreta.html
import { readFileSync, writeFileSync } from 'node:fs';
const t = (f, e = 'utf8') => readFileSync(new URL(f, import.meta.url), e);
const html = `<!doctype html>
<html lang="es-AR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#fff"><title>MiClub, la libreta</title><style>
@font-face{font-family:Chivo;src:url(data:font/woff2;base64,${t('../fuentes/chivo.woff2', 'base64')}) format("woff2");font-weight:400 900;font-display:swap}
${t('app.css')}</style></head><body><script>
const QRS=${t('../qr.json')};
${t('datos.js')}
${t('app.js')}</script></body></html>`;
writeFileSync(new URL('../../B2-libreta.html', import.meta.url), html);
console.log(Math.round(html.length / 1024) + ' kB');
