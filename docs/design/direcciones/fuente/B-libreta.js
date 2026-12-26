// Dirección B: la libreta de socio. Doce casilleros por año; lo pago lleva sello, lo que se debe queda tapado y dice Debe.
const giro = i => [-7, 4, -3, 8, -5, 2, 6, -8, 3, -4, 7, -2][i % 12];
const sello = (dia, mes, i) => `<svg class="sello" viewBox="0 0 60 60" style="--g:${giro(i)}deg" aria-hidden="true"><g fill="none" stroke="currentColor"><circle cx="30" cy="30" r="26" stroke-width="3.500"/><circle cx="30" cy="30" r="21" stroke-width="1"/></g><text x="30" y="33" text-anchor="middle" class="s-dia">${dia}</text><text x="30" y="44" text-anchor="middle" class="s-mes">${mes}</text></svg>`;
// Guarda de seguridad como la de los recibos: una sola línea calculada, sin imágenes.
const guarda = (() => { let d = ''; for (const [f, a] of [[0, 22], [1.05, 22], [2.1, 22], [3.14, 12], [4.2, 12]]) { for (let x = 0; x <= 400; x += 4) d += (x ? 'L' : 'M') + x + ' ' + (30 + a * Math.sin(x / 16 + f) * Math.cos(x / 95)).toFixed(1); } return `<svg class="guarda" viewBox="0 0 400 60" preserveAspectRatio="none" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1"/></svg>`; })();
const escudo = `<svg class="escudo" viewBox="0 0 100 100" aria-hidden="true"><g fill="none" stroke="currentColor"><circle cx="50" cy="50" r="46" stroke-width="4"/><circle cx="50" cy="50" r="39" stroke-width="1.500"/></g><text x="50" y="${club.sigla.length > 2 ? 65 : 68}" text-anchor="middle" font-size="${club.sigla.length > 2 ? 42 : 52}">${club.sigla}</text></svg>`;
const DIAS = [8, 9, 7, 10, 8, 5, 9, 10, 8, 9, 8, 5];
const anioDe = (p) => `<ol class="anio">${MESES.map((m, i) => { const debe = p.debe.some(d => d.startsWith(m)); const dia = p.nombre === 'Diego' || i < 11 ? DIAS[i] : 5;
  return `<li class="${debe ? 'debe' : ''}">${debe ? `<b>${m}</b><span>Debe</span>` : `<span class="oculto">${m}: pagó el ${dia}</span>${sello(dia, m, i + p.nombre.length)}`}</li>`; }).join('')}</ol>`;
const navB = (items, activo) => `<nav class="indice n${items.length}" aria-label="Principal">${items.map(t => `<a href="#" ${t === activo ? 'aria-current="page"' : ''}>${t}</a>`).join('')}</nav>`;
const ADMIN = ['Caja', 'Socios', 'Deudas', 'Cuotas', 'Más'];

const socio = () => `
<header class="tapa">${escudo}<div><p>${club.nombre}</p><h1>Familia Benítez</h1></div></header>
<main class="hojas">
${FAMILIA.map(p => { const m = p.debe.length * p.cuota; return `<section class="hoja">
  <header><div><h2>${p.nombre}</h2><p>${p.anio ? `${p.disciplina}, ${p.categoria.toLowerCase()} ${p.anio}` : 'Cuota social'}</p></div><a class="mat" href="#" aria-label="Carnet de ${p.nombre}, matrícula ${p.nro}"><span>Matrícula <b class="num">${p.nro}</b></span>${ico('qr', 26)}</a></header>
  ${anioDe(p)}
  ${m ? `<label class="elige"><input type="checkbox" checked data-monto="${m}"><span class="caja">${ico('tilde', 20)}</span><span>${p.debe.length > 1 ? 'Pagar noviembre y diciembre' : 'Pagar diciembre'}</span><b class="num">${$(m)}</b></label>` : `<p class="elige"><span class="hecho">${ico('tilde', 22)}</span><span>Año completo, no debe nada</span></p>`}
</section>`; }).join('')}
<p class="ultimo">Tu último pago: <b class="num">${$(12000)}</b> en efectivo, el 5 de diciembre. <a href="#">Ver recibos</a></p>
</main>
<div class="pie"><div class="cobro"><p>Total a pagar<b class="num" data-total>${$(67000)}</b></p><button class="pagar" data-pagar>Pagar</button></div>${navB(['Libreta', 'Recibos', 'Carnets'], 'Libreta')}</div>`;

// Los que deben se anotan como los tantos del truco: cuatro fósforos y uno cruzado son cinco.
const tantos = n => { let h = ''; for (let k = 0; k < Math.ceil(n / 5); k++) { const q = Math.min(5, n - k * 5), x = k * 33 + 4;
  const l = [`M${x} 25V5`, `M${x + 1} 4H${x + 21}`, `M${x + 22} 5V25`, `M${x + 21} 26H${x + 1}`, `M${x + 3} 23L${x + 19} 7`];
  const c = [[x, 5], [x + 21, 4], [x + 22, 25], [x + 1, 26], [x + 19, 7]];
  h += l.slice(0, q).map((d, i) => `<path d="${d}"/><circle cx="${c[i][0]}" cy="${c[i][1]}" r="2.600"/>`).join(''); }
  return `<svg class="tantos" width="${Math.ceil(n / 5) * 33}" height="30" viewBox="0 0 ${Math.ceil(n / 5) * 33} 30" aria-hidden="true">${h}</svg>`; };

const inicio = () => `
<header class="tapa chica">${escudo}<div><p>${club.nombre}</p><h1>Caja del club</h1></div></header>
<main class="libro">
  <section class="caja-dia"><h2>Viernes 18 de diciembre</h2>
    <table><thead class="oculto"><tr><th>Hora</th><th>Quién</th><th>Entró</th></tr></thead><tbody>${MOVS.map(m => `<tr><td class="num">${m[0]}</td><td>${m[1]}<small>${m[2]}</small></td><td class="num">${$(m[3])}</td></tr>`).join('')}
    <tr class="vacia"><td></td><td><a href="#">Anotar otro pago</a></td><td></td></tr></tbody>
    <tfoot><tr><td colspan="2">Entró hoy</td><td class="num">${$(107000)}</td></tr><tr class="mes"><td colspan="2">Entró de la cuota de diciembre</td><td class="num">${$(MES.cobrado)}</td></tr><tr class="mes"><td colspan="2">Falta cobrar</td><td class="num">${$(MES.falta)}</td></tr></tfoot></table></section>
  <a class="papelito" href="#"><b>4 transferencias sin nombre</b><span class="num">Son ${$(88000)}. Ver de quién es cada una</span></a>
  <section class="faltan"><h2>Quién falta en diciembre</h2><p>Un fósforo por socio, como en el truco. En total son 61.</p>
  ${DISCIPLINAS.map(d => `<h3>${d.n}</h3><ul>${d.cat.map(([c, n, p]) => `<li><a href="#"><span class="cat num">${c}</span>${tantos(n - p)}<span class="num deN">${n - p} de ${n}</span></a></li>`).join('')}</ul>`).join('')}</section>
</main>
<div class="pie"><button class="pagar ancho-total">Anotar un pago</button>${navB(ADMIN, 'Caja')}</div>`;

const CUATRO = ['sep', 'oct', 'nov', 'dic'];
const casillas = (d, k) => CUATRO.map((m, i) => d.cuales.includes(m) ? `<span class="hueco"><span class="oculto">${m}: </span>Debe</span>` : `<span><span class="oculto">${m}: pagó</span>${sello(DIAS[8 + i] + (k === 2 ? 0 : (k + i) % 3), m, i + k)}</span>`).join('');
const deudores = () => `
<header class="tapa filtro"><h1><span class="oculto">Deudores de </span><button>Fútbol ${ico('abajo', 20)}</button><button>Infantil ${ico('abajo', 20)}</button><button class="num">2012 ${ico('abajo', 20)}</button></h1>
<p><b>9 de 22</b> deben <b class="num">${$(DEUDA_2012)}</b></p></header>
<main class="planilla"><div class="cab" aria-hidden="true"><span></span>${CUATRO.map(m => `<span>${m}</span>`).join('')}</div>
<ol>${DEUDORES.map((d, k) => `<li><div class="quien"><a href="#"><b>${d.apellido}, ${d.nombre}</b><small>${d.aviso}</small></a></div><b class="num monto">${$(d.monto)}</b>
<button class="msj" aria-label="${d.aviso === 'Sin teléfono' ? 'Agregar teléfono de' : 'Escribirle a'} ${d.tutor}">${ico(d.aviso === 'Sin teléfono' ? 'mas1' : 'mensaje')}</button><div class="cuatro">${casillas(d, k)}</div></li>`).join('')}</ol></main>
<div class="pie"><button class="pagar ancho-total">Avisar a los 8 con teléfono</button>${navB(ADMIN, 'Deudas')}</div>`;

const CTA = [['01/09', 'Cuota de septiembre', 23000, 0], ['08/09', 'Pago, Mercado Pago', 0, 23000], ['01/10', 'Cuota de octubre', 23000, 0], ['09/10', 'Pago, Mercado Pago', 0, 23000], ['01/11', 'Cuota de noviembre', 23000, 0], ['01/12', 'Cuota de diciembre', 23000, 0]];
const escritorio = () => { let s = 0; return `
<div class="mostrador"><header class="lomo-sup">${escudo}<p>${club.nombre}</p><p class="der">Silvia Roldán, tesorera</p></header>
<div class="abierto">
 <section class="pagina izq"><header><h1><button>Fútbol ${ico('abajo', 20)}</button><button>Infantil ${ico('abajo', 20)}</button><button class="num">2012 ${ico('abajo', 20)}</button></h1><p><b>9 de 22</b> deben <b class="num">${$(DEUDA_2012)}</b></p></header>
  <table class="matriz"><thead><tr><th>Jugador</th>${CUATRO.map(m => `<th>${m}</th>`).join('')}<th class="d">Debe</th></tr></thead><tbody>${DEUDORES.map((d, k) => `<tr ${d.apellido === 'Benítez' ? 'aria-selected="true"' : ''}><td><a href="#"><b>${d.apellido}, ${d.nombre}</b><small>${d.aviso}</small></a></td>${CUATRO.map((m, i) => `<td class="c">${d.cuales.includes(m) ? '<span class="hueco">Debe</span>' : sello(DIAS[8 + i] + (k === 2 ? 0 : (k + i) % 3), m, i + k)}</td>`).join('')}<td class="d num"><b>${$(d.monto)}</b></td></tr>`).join('')}</tbody></table>
  <button class="pagar">Avisar a los 8 con teléfono</button></section>
 <section class="pagina der">${guarda}<header><div><h2>Benítez, Thiago</h2><p>Matrícula 2114. Fútbol, infantil, 2012.<br>Paga Diego Benítez, 221 555-0148.</p></div></header>
  ${anioDe(FAMILIA[0])}
  <table class="cuenta"><thead><tr><th>Fecha</th><th>Detalle</th><th class="d">Debe</th><th class="d">Haber</th><th class="d">Saldo</th></tr></thead><tbody>${CTA.map(c => { s += c[2] - c[3]; return `<tr><td class="num">${c[0]}</td><td>${c[1]}</td><td class="d num">${c[2] ? $(c[2]) : ''}</td><td class="d num">${c[3] ? $(c[3]) : ''}</td><td class="d num"><b>${$(s)}</b></td></tr>`; }).join('')}</tbody></table>
  <div class="acciones"><button class="pagar">Anotar pago de ${$(46000)}</button><button class="segunda">Escribirle a Diego</button></div></section>
 <nav class="lenguetas" aria-label="Principal">${['Caja', 'Socios', 'Deudas', 'Cuotas', 'Transferencias', 'Precios', 'El club'].map(t => `<a href="#" ${t === 'Deudas' ? 'aria-current="page"' : ''}>${t}</a>`).join('')}</nav>
</div></div>`; };
montar({ socio, inicio, deudores, escritorio });
