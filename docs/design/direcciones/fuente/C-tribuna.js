// Dirección C: la tribuna. Un asiento es un lugar en el club: pintado si está pago, vacío si se debe.
const azar = s => () => (s = (s * 16807) % 2147483647) / 2147483647;
const SILLA = 'M3 1h8a2 2 0 0 1 2 2v7H1V3a2 2 0 0 1 2-2zM0 11.200h14V14H0z';
const silla = (llena, s = 24) => `<svg class="silla" width="${s}" height="${s}" viewBox="-1 -1 16 16" aria-hidden="true"><path d="${SILLA}" fill="${llena ? T.base : '#fff'}" stroke="${llena && T.base === T.tinta ? T.base : T.profundo}" stroke-width="1.200"/></svg>`;

// Plano del estadio: cada disciplina es una tribuna y cada categoría, un sector.
function sector(cat, disciplina, x, y, cols, sem, elegido) {
  const [n, total, pagos] = cat, r = azar(sem), debe = new Set(); while (debe.size < total - pagos) debe.add(Math.floor(r() * total));
  const filas = Math.ceil(total / cols); let s = '';
  for (let i = 0; i < total; i++) { const f = Math.floor(i / cols), c = i % cols, p = !debe.has(i);
    s += `<path transform="translate(${x + c * 16} ${y + f * 16})" d="${SILLA}" fill="${p ? T.base : '#fff'}" stroke="${T.profundo}" stroke-width="${p ? .8 : 1.300}" ${p ? '' : 'stroke-dasharray="2.200 1.500"'}/>`; }
  const w = cols * 16, h = filas * 16;
  return { w, h, svg: `<a href="#" class="sector" aria-label="${disciplina} ${n}: deben ${total - pagos} de ${total}"><rect x="${x - 5}" y="${y - 5}" width="${w + 8}" height="${h + 8}" rx="4" fill="${elegido ? '#fff' : 'transparent'}" stroke="${elegido ? T.profundo : 'none'}" stroke-width="3"/>${s}</a>` };
}
function estadio(elegido) {
  let s = ''; const D = Object.fromEntries(DISCIPLINAS.map(d => [d.n, d])); const et = (x, y, t, a = 'middle') => { s += `<text x="${x}" y="${y}" text-anchor="${a}">${t}</text>`; };
  const fila = (nombre, y, cols, ini, gap, yt, sem) => { let x = ini; D[nombre].cat.forEach((c, i) => { const k = sector(c, nombre, x, y, cols[i], sem + i * 7); s += k.svg; et(x + k.w / 2 - 1, yt, c[0]); x += k.w + gap; }); };
  fila('Vóley', 26, [6, 6, 5], 58, 16, 92, 11);
  fila('Patín', 463, [5, 4], 12, 14, 455, 31); fila('Básquet', 463, [5, 6], 192, 14, 455, 51);
  let y = 112; D['Fútbol'].cat.slice(0, 3).forEach((c, i) => { const k = sector(c, 'Fútbol', 8, y, 4, 71 + i * 5, elegido === c[0]); s += k.svg; et(80, y + k.h / 2 + 5, c[0], 'start'); y += k.h + 16; });
  y = 106; D['Fútbol'].cat.slice(3).forEach((c, i) => { const k = sector(c, 'Fútbol', 318, y, 4, 91 + i * 5, elegido === c[0]); s += k.svg; et(308, y + k.h / 2 + 5, c[0], 'end'); y += k.h + 12; });
  s += `<text class="tribuna" x="195" y="13" text-anchor="middle">Vóley</text><text class="tribuna" x="91" y="531" text-anchor="middle">Patín</text><text class="tribuna" x="287" y="531" text-anchor="middle">Básquet</text>`;
  const L = T.onbase;
  return `<svg class="estadio" viewBox="0 0 390 538" role="group" aria-label="Plano de socios por disciplina y categoría">
   <g class="cancha"><rect x="142" y="112" width="104" height="316" fill="${T.base}"/><g fill="none" stroke="${L}" stroke-width="2"><rect x="147" y="117" width="94" height="306"/><path d="M147 270H241M170 117v30h48v-30M170 423v-30h48v30"/></g>
   <g fill="${L}" text-anchor="middle"><text class="golazo" x="194" y="252">172</text><text x="194" y="296" class="pago">de 233</text><text x="194" y="318" class="pago">ya pagaron</text></g></g>
   ${s}<text class="tribuna" transform="translate(135 270) rotate(-90)" text-anchor="middle">Fútbol</text><text class="tribuna" transform="translate(253 270) rotate(90)" text-anchor="middle">Fútbol</text></svg>`;
}
const navC = (items, activo) => `<nav class="nav n${items.length}" aria-label="Principal">${items.map(([t, i]) => `<a href="#" ${t === activo ? 'aria-current="page"' : ''}>${ico(i)}<span>${t}</span></a>`).join('')}</nav>`;
const ADMIN = [['Tribuna', 'inicio'], ['Socios', 'socios'], ['Deudas', 'cobrar'], ['Cuotas', 'cuotas'], ['Más', 'mas']];

const pase = (p, i) => `<li class="pase" id="pase-${i}" aria-label="Carnet de ${p.nombre}"><div class="cinta" aria-hidden="true"></div><div class="plastico">
  <div class="ranura" aria-hidden="true"></div><p class="club">${club.nombre}</p>
  <h2>${p.nombre}<br>${p.apellido}</h2>
  <div class="ubic"><dl><div><dt>Disciplina</dt><dd>${p.anio ? p.disciplina : 'Social'}</dd></div><div><dt>Categoría</dt><dd>${p.anio ? p.categoria + ' ' + p.anio : 'Activo'}</dd></div><div><dt>Socio</dt><dd class="num">${p.nro}</dd></div></dl>${qr(p.nro)}</div></div></li>`;
const DEBE = [['Noviembre', 'Thiago', 23000], ['Diciembre', 'Thiago', 23000], ['Diciembre', 'Martina', 21000]];
const socio = () => `
<main class="credencial"><h1 class="oculto">Carnets de la familia Benítez</h1>
  <ul class="pases" tabindex="0" aria-label="Carnets, deslizá para ver los demás">${FAMILIA.map(pase).join('')}</ul>
  <nav class="quienes" aria-label="Ver carnet de">${FAMILIA.map((p, i) => `<a href="#pase-${i}" ${i ? '' : 'aria-current="true"'}>${p.nombre}</a>`).join('')}</nav>
  <section class="cuentas"><h2>Debés ${$(67000)} en 3 cuotas</h2><ul>${DEBE.map(([m, q, n]) => `<li><label><input type="checkbox" checked data-monto="${n}"><svg class="silla" width="34" height="34" viewBox="-1 -1 16 16" aria-hidden="true"><path d="${SILLA}"/><path class="tic" d="M3.800 5.200l2.300 2.400 4.200-4.600"/></svg><span><b>${m}</b> de ${q}</span><b class="num">${$(n)}</b></label></li>`).join('')}</ul>
  <h2>Últimos pagos</h2><ul class="hechos">${PAGOS.map(p => `<li>${silla(true, 26)}<span>${p.que}<small>${p.d} de ${{ dic: 'diciembre', nov: 'noviembre', oct: 'octubre' }[p.m]}, ${p.medio === 'Mercado Pago' ? p.medio : p.medio.toLowerCase()}</small></span><span class="num">${$(p.monto)}</span></li>`).join('')}</ul></section>
</main>
<div class="pie"><button class="pagar" data-pagar><span>Pagar</span><b class="num" data-total>${$(67000)}</b></button>${navC([['Mi lugar', 'inicio'], ['Pagos', 'pagos'], ['Mis datos', 'socios']], 'Mi lugar')}</div>`;

const inicio = () => `
<header class="cartel"><p>${club.nombre}</p><h1>La tribuna de diciembre</h1></header>
<main class="plano">
  <p class="clave"><span>${silla(true)} Pagó</span><span>${silla(false)} Debe</span><span>Tocá un sector para ver quiénes son.</span></p>
  ${estadio()}
  <dl class="plata"><div><dt>Cobrado</dt><dd class="num">${$(MES.cobrado)}</dd></div><div><dt>Falta</dt><dd class="num">${$(MES.falta)}</dd></div></dl>
  <a class="flechazo" href="#"><span><b>4 transferencias sin nombre</b>${$(88000)} para ubicar</span>${ico('flecha', 32)}</a>
  <a class="flechazo dos" href="#"><span><b>61 socios deben diciembre</b>Escribirles por WhatsApp</span>${ico('flecha', 32)}</a>
</main>
<div class="pie"><button class="pagar"><span>Registrar un pago</span>${ico('mas1', 28)}</button>${navC(ADMIN, 'Tribuna')}</div>`;

// Los 22 de la categoría, por apellido.
const PAGARON = ['Aguirre', 'Bravo', 'Cáceres', 'Duarte', 'Ferreyra', 'Godoy', 'Ibarra', 'Luna', 'Medina', 'Ponce', 'Quiroga', 'Torres', 'Vera'];
const LUGARES = [...PAGARON.map(a => ({ apellido: a })), ...DEUDORES].sort((a, b) => a.apellido.localeCompare(b.apellido, 'es'));
const butacas = `<ul class="butacas">${LUGARES.map(l => `<li><button class="${l.meses ? 'vacia' : ''}" ${l.apellido === 'Farías' ? 'aria-pressed="true"' : ''} aria-label="${l.apellido}: ${l.meses ? `debe ${l.meses} ${l.meses > 1 ? 'meses' : 'mes'}` : 'pagó'}">${l.apellido}</button></li>`).join('')}</ul>`;
const sillas = n => `<span class="sillas" role="img" aria-label="Debe ${n} ${n > 1 ? 'meses' : 'mes'}">${silla(false, 22).repeat(n)}</span>`;
const filtros = `<div class="senal"><button>Fútbol ${ico('abajo', 20)}</button><button>Infantil ${ico('abajo', 20)}</button><button class="num">2012 ${ico('abajo', 20)}</button></div>`;
const deudores = () => `
<header class="cartel"><h1 class="oculto">Deudores de fútbol infantil 2012</h1>${filtros}<p class="tot"><b>9 de 22</b> deben <b class="num">${$(DEUDA_2012)}</b></p></header>
<main class="grada">${butacas}
  <ol class="fila-deuda">${DEUDORES.map(d => `<li><a href="#"><b>${d.apellido}, ${d.nombre}</b><small>${d.aviso}</small></a><div class="der"><b class="num">${$(d.monto)}</b>${sillas(d.meses)}</div><button class="msj" aria-label="${d.aviso === 'Sin teléfono' ? 'Agregar teléfono de' : 'Escribirle a'} ${d.tutor}">${ico(d.aviso === 'Sin teléfono' ? 'mas1' : 'mensaje')}</button></li>`).join('')}</ol></main>
<div class="pie"><button class="pagar"><span>Avisar a los 8 con teléfono</span>${ico('mensaje', 28)}</button>${navC(ADMIN, 'Deudas')}</div>`;

const escritorio = () => `
<header class="cartel sup"><p class="nombre">${club.nombre}</p><nav aria-label="Principal">${['Tribuna', 'Socios', 'Deudas', 'Cuotas', 'Transferencias', 'Precios', 'El club'].map(t => `<a href="#" ${t === 'Tribuna' ? 'aria-current="page"' : ''}>${t}${t === 'Transferencias' ? ' (4)' : ''}</a>`).join('')}</nav><p>Silvia Roldán</p></header>
<main class="predio">
 <section class="izq"><div class="tit"><h1>La tribuna de diciembre</h1><p class="clave"><span>${silla(true)} Pagó</span><span>${silla(false)} Debe</span></p></div>${estadio('2012')}
  <dl class="plata"><div><dt>Cobrado</dt><dd class="num">${$(MES.cobrado)}</dd></div><div><dt>Falta</dt><dd class="num">${$(MES.falta)}</dd></div></dl></section>
 <section class="derecha"><header>${filtros}<p class="tot"><b>9 de 22</b> deben <b class="num">${$(DEUDA_2012)}</b></p></header>
  <table><thead><tr><th>Jugador</th><th>Quién paga</th><th>Aviso</th><th>Meses</th><th class="d">Deuda</th><th><span class="oculto">Acciones</span></th></tr></thead><tbody>${DEUDORES.map(d => `<tr><td><b>${d.apellido}, ${d.nombre}</b></td><td>${d.tutor}</td><td>${d.aviso}</td><td>${sillas(d.meses)}</td><td class="d num"><b>${$(d.monto)}</b></td><td><button class="reg" aria-label="Registrar pago de ${d.nombre} ${d.apellido}">Registrar pago</button></td></tr>`).join('')}</tbody></table>
  <button class="pagar"><span>Avisar a los 8 con teléfono</span>${ico('mensaje', 26)}</button></section>
</main>`;
montar({ socio, inicio, deudores, escritorio });
document.querySelector('.quienes')?.addEventListener('click', e => { const a = e.target.closest('a'); if (!a) return; e.preventDefault(); document.querySelector(a.getAttribute('href')).scrollIntoView({ block: 'nearest', inline: 'center', behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' }); document.querySelectorAll('.quienes a').forEach(x => x.toggleAttribute('aria-current', x === a)); });
