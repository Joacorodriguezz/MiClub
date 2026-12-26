const $1 = (s, e = document) => e.querySelector(s), $$ = (s, e = document) => [...e.querySelectorAll(s)];
const plata = n => '$\u00a0' + n.toLocaleString('es-AR'), num = n => n.toLocaleString('es-AR');
const uno = (n, s, p) => `${num(n)} ${n === 1 ? s : p}`;
const mayus = t => t[0].toUpperCase() + t.slice(1);
const PARAM = new URLSearchParams(location.search);

/* ---------- Color: uno obligatorio, el segundo opcional ---------- */
const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const mezcla = (a, b, t) => '#' + rgb(a).map((v, i) => Math.round(v * (1 - t) + rgb(b)[i] * t).toString(16).padStart(2, '0')).join('');
const lum = h => { const [r, g, b] = rgb(h).map(v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
const contraste = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
const oscurecer = (c, min) => { let t = 0; while (contraste(mezcla(c, '#000000', t), '#FFFFFF') < min) t += .02; return mezcla(c, '#000000', t); };
function tema(c1, c2) {
  const claro = contraste(c1, '#FFFFFF') < 3;
  const tinta = mezcla('#101216', c1, claro ? .03 : .14);
  const sobre = c => contraste(c, '#FFFFFF') >= 4.5 ? '#FFFFFF' : contraste(c, tinta) >= 4.5 ? tinta : '#000000';
  const fuerte = claro ? tinta : oscurecer(c1, 5.5);
  const segundo = c2 || (claro ? tinta : mezcla(c1, '#000000', .5));
  // El segundo color solo se usa en botones si se lee; si no, el botón sale del principal.
  const accion = c2 && contraste(c2, '#FFFFFF') >= 4.5 && contraste(c2, c1) >= 1.2 ? c2 : fuerte;
  return { c1, on1: sobre(c1), c2: segundo, tinta, fuerte, accion, onaccion: '#FFFFFF', borde: claro ? tinta : c1,
    suelo: lum(c1) > .9 ? '#EEF0F2' : mezcla('#FFFFFF', c1, claro ? .2 : .08), linea: mezcla('#FFFFFF', tinta, .16) };
}
const CLUBES = { azul: ['Los Ceibos', '#1638A8', '#D81F2A'], rojo: ['Unión Berisso', '#C4161C', ''], amarillo: ['Defensores de Tolosa', '#FFD21A', ''], blanco: ['Unión del Dique', '#FFFFFF', ''] };
const E = { club: CLUBES[PARAM.get('club')] || CLUBES.azul, q: '', d: '', c: '', anio: '', meses: '', aviso: '', todos: false, orden: 'deuda', porFamilia: true, elegidas: new Set(), socio: null, pestania: 0, bloqueo: false };
function pintarClub() { const t = tema(E.club[1], E.club[2]); for (const k in t) document.documentElement.style.setProperty('--' + k, t[k]); $1('meta[name=theme-color]').content = t.c1; }

/* ---------- Datos ---------- */
let BASE = generar(Math.min(5000, +PARAM.get('socios') || 1800));
const MIA = () => BASE.familias[0];

/* ---------- Íconos ---------- */
const I = { inicio: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z', deudas: 'M4 4h16v16H4zM4 12h16M12 4v16', socios: 'M9 11a3.500 3.500 0 1 0-.01 0M3 20c0-6 12-6 12 0M16 4.500a3.500 3.500 0 0 1 0 6.500M18 14.500c2 .8 3 2.500 3 5.500', club: 'M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z', sigue: 'M9 5l7 7-7 7', vuelve: 'M15 5l-7 7 7 7', abre: 'M5 9l7 7 7-7', busca: 'M10.500 17a6.500 6.500 0 1 0-.01 0M15.500 15.500L21 21', filtro: 'M4 6h16M7 12h10M10 18h4', x: 'M6 6l12 12M18 6L6 18', si: 'M4 12l5.500 6L20 6', recibo: 'M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2zM9 8h6M9 12h6', carnet: 'M3 5h18v14H3zM7 15c0-3 5-3 5 0M9.500 9.500a1 1 0 1 0 .01 0M15 10h3M15 14h3' };
const ico = (n, s = 22) => `<svg class="ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.200" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${I[n]}"/></svg>`;
const sigla = () => `<i class="sigla" aria-hidden="true">${E.club[0].split(' ').filter(p => /^[A-ZÁÉÍÓÚÑ]/.test(p)).slice(0, 2).map(p => p[0]).join('')}</i>`;

/* ---------- La firma: casillero y sello ---------- */
// Versión mínima: marzo a diciembre en 98 px. Círculo pagó, cuadrado debe, medio cuadrado pagó una parte.
// Los meses con el mismo estado comparten un solo trazo: dos o tres elementos por fila en lugar de diez.
const disco = (x, r) => `M${x + 4 - r} 6a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
const MARCA = {
  P: ['t-p', x => disco(x, 3.3)], D: ['t-d', x => `M${x} 0h8v12h-8z`], A: ['t-d', x => `M${x} 0h8v12h-8zM${x + 1.5} 1.5v4.5h5v-4.5z`],
  B: ['t-b', x => disco(x, 2.7)], X: ['t-n', x => `M${x + 1.5} 3.5l5 5m0-5l-5 5`], N: ['t-n', x => `M${x + 1.5} 6h5`],
};
const trazos = t => [...new Set(t)].map(e => `<path class="${MARCA[e][0]}" d="${[...t].map((c, i) => c === e ? MARCA[e][1](i * 10) : '').join('')}"/>`).join('');
const TIRAS = {}; // hay pocas combinaciones distintas: cada dibujo se arma una sola vez
const tira = (t, meses) => (TIRAS[t] ||= `<svg class="tira" width="98" height="12" viewBox="0 0 98 12" aria-hidden="true">${trazos(t)}</svg>`)
  + `<span class="oculto">${meses ? `Debe ${uno(meses, 'mes', 'meses')}` : 'Al día'}</span>`;
function casillero(k, m, nuevo) {
  const mes = MESES[m];
  const [voz, dentro] = {
    P: () => [`${mes}: pagó el ${k.dia}`, `<i class="sello${nuevo ? ' cae' : ''}">${k.dia}</i>`],
    D: () => [`${mes}: debe ${plata(k.debe)}`, `<b class="num">${num(k.debe)}</b>`],
    A: () => [`${mes}: pagó una parte, falta ${plata(k.debe)}`, `<b class="num falta">${num(k.debe)}</b>`],
    B: () => [`${mes}: beca`, '<i class="sello beca">beca</i>'],
    N: () => [`${mes}: no se cobra`, '<i class="raya"></i>'],
    X: () => [`${mes}: cargo anulado. ${k.motivo}`, '<i class="anul">anulado</i>'],
  }[k.e]();
  return `<li class="c-${k.e}"><span class="oculto">${voz}</span><span aria-hidden="true" class="mes">${mes.slice(0, 3)}</span><span aria-hidden="true" class="dentro">${dentro}</span></li>`;
}
const libreta = (x, nuevos = new Set()) => x.ins.map((i, j) => `<section class="libreta"><header><h3>${DISCIPLINAS[i.d].nombre}<span>${CATS[i.c].nombre}</span></h3>
  <p class="num">${i.beca === 100 ? 'Beca total' : `${plata(Math.round(i.precio))} por mes${i.beca ? `, con beca del ${i.beca} %` : i.hermano ? ', con descuento por hermano' : ''}`}</p></header>
  <ol class="anio">${i.cas.map((k, m) => casillero(k, m, nuevos.has(`${x.id}.${j}.${m}`))).join('')}</ol></section>`).join('');
const leyenda = x => {
  const hay = new Set(x.ins.flatMap(i => i.cas.map(k => k.e)));
  return `<ul class="leyenda">${[['P', 'Pagó, con el día'], ['D', 'Debe'], ['A', 'Pagó una parte'], ['B', 'Beca total'], ['X', 'Anulado'], ['N', 'No se cobra']].filter(l => hay.has(l[0]))
    .map(([e, t]) => `<li><svg width="10" height="12" viewBox="0 0 8 12" aria-hidden="true">${trazos(e)}</svg>${t}</li>`).join('')}</ul>`;
};
// Escala fija: siempre diez casilleros, cada uno es el 10 %. Se lee igual con 60 socios que con 3.000.
const decena = (p, clase = '') => `<span class="decena ${clase}" aria-hidden="true">${Array.from({ length: 10 }, (_, i) => { const v = Math.round(Math.max(0, Math.min(1, p * 10 - i)) * 4) * 25; return `<i>${v ? `<b style="--v:${v}%"></b>` : ''}</i>`; }).join('')}</span>`;
const pct = p => `${Math.round(p * 100)} %`;

/* ---------- Resúmenes ---------- */
function resumen(filtro = () => true, m = 11, hasta = 31) {
  let cuotas = 0, pagas = 0, total = 0, cobrado = 0, vencido = 0; const deben = new Set();
  for (const x of BASE.socios) for (const i of x.ins) {
    if (!filtro(i)) continue; const k = i.cas[m];
    if (k.total && k.e !== 'X') { cuotas++; total += k.total; if (k.e === 'P' && k.dia <= hasta) { pagas++; cobrado += k.total; } if (k.e === 'A') cobrado += k.total - k.debe; }
    const d = i.cas.reduce((a, c) => a + c.debe, 0); if (d) { vencido += d; deben.add(x.id); }
  }
  return { cuotas, pagas, p: cuotas ? pagas / cuotas : 1, total, cobrado, vencido, deben: deben.size };
}
const avisoDe = f => !f.aviso ? 'Sin avisar' : f.aviso.t === 'avisado' ? (f.aviso.hoy ? 'Mensaje listo para enviar' : `Avisado el ${f.aviso.d}/12`) : `Prometió pagar el ${f.aviso.d}/12`;
const PASA = { sin: f => !f.aviso && f.tel, promesa: f => f.aviso?.t === 'prometio' && f.aviso.d < HOY.d, sintel: f => !f.tel };

/* ---------- Inicio del administrativo ---------- */
function verInicio() {
  const F = BASE.familias.filter(f => f.debe), n = k => F.filter(PASA[k]).length, tr = Math.max(1, Math.round(BASE.socios.length / 260));
  const tareas = [
    [tr, uno(tr, 'transferencia', 'transferencias').replace(/^\S+ /, '') + ' sin nombre', 'Falta decir de quién son', '#fuera'],
    [n('promesa'), n('promesa') === 1 ? 'familia prometió y no pagó' : 'familias prometieron y no pagaron', 'La fecha ya pasó', 'promesa'],
    [n('sin'), n('sin') === 1 ? 'familia debe y nadie le avisó' : 'familias deben y nadie les avisó', 'Se les puede escribir ahora', 'sin'],
    [n('sintel'), n('sintel') === 1 ? 'familia debe y no tiene teléfono' : 'familias deben y no tienen teléfono', 'Pedilo en la secretaría', 'sintel'],
  ].filter(t => t[0]);
  const g = resumen(), nov = resumen(undefined, 10, HOY.d), igual = pct(g.p) === pct(nov.p);
  const D = DISCIPLINAS.map(d => ({ d, r: resumen(i => i.d === d.i) })).filter(x => x.r.cuotas).sort((a, b) => a.r.p - b.r.p);
  const tasa = g.deben / BASE.socios.length;
  const C = CATS.map(c => {
    let s = 0, deben = 0; for (const x of BASE.socios) for (const i of x.ins) if (i.c === c.i) { s++; if (i.cas.some(k => k.debe)) deben++; }
    return { c, n: s, deben, t: s ? deben / s : 0 };
  });
  const alerta = C.filter(k => k.deben >= 4 && k.t > tasa * 1.25).sort((a, b) => b.t - a.t).slice(0, 3);
  const filaCat = k => `<li><button data-cat="${k.c.i}"><span>${k.c.nombre}</span>${decena(1 - k.t, 'mini')}<span class="num">${k.deben ? `deben ${k.deben} de ${k.n}` : 'al día'}</span></button></li>`;
  $1('#p-inicio').innerHTML = `<header class="banda"><div class="ancho"><p class="club">${sigla()}<span>${E.club[0]}</span></p><h1 tabindex="-1">Para hacer hoy<small>Viernes 18 de diciembre</small></h1>
    <ul class="tareas">${tareas.map(t => `<li><button data-tarea="${t[3]}"><b class="num">${num(t[0])}</b><span>${t[1]}<small>${t[2]}</small></span>${ico('sigue')}</button></li>`).join('')}</ul></div></header>
  <div class="ancho cuerpo"><div><section><h2>Diciembre va por el ${pct(g.p)}</h2>${decena(g.p, 'grande')}
    <p>${igual ? 'Igual que noviembre a esta altura.' : `A esta altura de noviembre iba por el ${pct(nov.p)}.`}</p>
    <dl class="cifras"><div><dt>Cobrado</dt><dd class="num">${plata(g.cobrado)}</dd></div><div><dt>Falta de diciembre</dt><dd class="num">${plata(g.total - g.cobrado)}</dd></div><div><dt>Falta de meses anteriores</dt><dd class="num">${plata(g.vencido - g.total + g.cobrado)}</dd></div></dl></section></div>
  <section class="disc"><h2>Por disciplina</h2><p>Primero la más atrasada. Tocá una para ver sus categorías.</p>${D.map(({ d, r }) => `<details><summary><b class="d-n">${d.nombre}</b><span class="num d-p">${pct(r.p)}</span>${decena(r.p)}<span class="num d-d">deben ${uno(r.deben, 'socio', 'socios')}</span><span class="num d-m">${plata(r.vencido)}</span>${ico('abre', 20)}</summary>
    <ul class="cats">${C.filter(k => k.c.d === d.i && k.n).sort((a, b) => b.t - a.t).map(filaCat).join('')}</ul><button class="enlace" data-disc="${d.i}">Ver los deudores de ${d.nombre.toLowerCase()}</button></details>`).join('')}</section>
  ${alerta.length ? `<section class="alerta"><h2>Categorías para mirar</h2><p>En todo el club debe el ${pct(tasa)} de los socios. Acá, bastante más.</p><ul>${alerta.map(k => `<li><button data-cat="${k.c.i}"><b>${DISCIPLINAS[k.c.d].nombre} ${k.c.nombre}</b><span class="num">Deben ${k.deben} de ${k.n}, el ${pct(k.t)}</span>${ico('sigue')}</button></li>`).join('')}</ul></section>` : ''}</div>`;
}

/* ---------- Deudores: filtro, orden y carga por tramos ---------- */
// Primero lo que entra en la pantalla, para responder ya; el resto llega de a tramos.
const PRIMERO = 9, TRAMO = 12, COLADOR = new Intl.Collator('es');
// El orden alfabético se calcula una sola vez: comparar textos en cada filtro es lo más caro.
const ordenar = () => [...BASE.socios].sort((p, q) => COLADOR.compare(p.fam.apellido, q.fam.apellido) || COLADOR.compare(p.nombre, q.nombre)).forEach((x, i) => x.pos = i);
ordenar();
let RES = { filas: [], socios: 0, debe: 0, familias: new Set() }, puestos = 0;
function filtrar() {
  const pal = llano(E.q).split(/\s+/).filter(Boolean), d = E.d === '' ? -1 : +E.d, c = E.c === '' ? -1 : +E.c, a = +E.anio, m = +E.meses, av = PASA[E.aviso];
  const de = [], grupos = new Map(); let debe = 0;
  for (const x of BASE.socios) {
    if (!E.todos && !x.debe) continue;
    if (a && x.anio !== a) continue;
    if (m && (m === 4 ? x.meses < 4 : x.meses !== m)) continue;
    if (av && !av(x.fam)) continue;
    if (d >= 0 && !x.ins.some(i => i.d === d && (c < 0 || i.c === c) && (E.todos || i.cas.some(k => k.debe)))) continue;
    if (d < 0 && c >= 0 && !x.ins.some(i => i.c === c && (E.todos || i.cas.some(k => k.debe)))) continue;
    if (pal.length && !pal.every(p => x.busca.includes(p))) continue;
    de.push(x); debe += x.debe;
    const g = grupos.get(x.fam); g ? g.push(x) : grupos.set(x.fam, [x]);
  }
  const filas = E.porFamilia ? [...grupos].map(([f, xs]) => ({ f, xs, debe: xs.reduce((s, x) => s + x.debe, 0), meses: Math.max(...xs.map(x => x.meses)) })) : de.map(x => ({ f: x.fam, xs: [x], debe: x.debe, meses: x.meses }));
  const porNombre = (p, q) => p.xs[0].pos - q.xs[0].pos;
  filas.sort({ deuda: (p, q) => q.debe - p.debe || porNombre(p, q), meses: (p, q) => q.meses - p.meses || q.debe - p.debe, nombre: porNombre }[E.orden]);
  RES = { filas, socios: de.length, debe, familias: new Set(grupos.keys()) };
}
const renglon = (x, conApellido) => `<a href="#/socio/${x.id}" class="renglon" data-id="${x.id}"${x.id === E.socio ? ' aria-current="true"' : ''}><span class="quien">${conApellido ? `${x.fam.apellido}, ${x.nombre}` : x.nombre}</span><span class="num cuanto">${x.debe ? plata(x.debe) : 'Al día'}</span><span class="cat">${x.etiqueta}</span>${tira(x.tira, x.meses)}</a>`;
function fila({ f, xs, debe }) {
  const varios = xs.length > 1, av = f.debe && (f.aviso || !f.tel) ? `<span class="aviso">${f.tel ? avisoDe(f) : 'Sin teléfono'}</span>` : '';
  const marca = f.debe ? `<label class="marca"><input type="checkbox" data-fam="${f.id}"${E.elegidas.has(f.id) ? ' checked' : ''}><span class="caja">${ico('si', 18)}</span><span class="oculto">Elegir a ${varios ? `la familia ${f.apellido}` : `${xs[0].nombre} ${f.apellido}`}</span></label>` : '<span></span>';
  return `<li class="fila${varios ? ' grupo' : ''}${E.elegidas.has(f.id) ? ' si' : ''}">${marca}<div>${varios ? `<p class="fam"><b>Familia ${f.apellido}</b><b class="num">${debe ? plata(debe) : ''}</b></p>` : ''}${xs.map(x => renglon(x, !varios)).join('')}${av}</div></li>`;
}
const VIGIA = new IntersectionObserver(e => e.at(-1).isIntersecting && puestos < RES.filas.length && sumarTramo(), { rootMargin: '1500px' });
function sumarTramo(n = TRAMO) {
  $1('#lista').insertAdjacentHTML('beforeend', RES.filas.slice(puestos, puestos + n).map(fila).join('')); puestos = Math.min(RES.filas.length, puestos + n);
  const faltan = RES.filas.length - puestos; $1('#mas').hidden = !faltan; $1('#mas').textContent = `Mostrar más, quedan ${num(faltan)}`;
  if (faltan) { VIGIA.unobserve($1('#mas')); VIGIA.observe($1('#mas')); } // si todavía está cerca, pide otro tramo
}
function listar(conservar) {
  filtrar(); const antes = conservar ? Math.max(puestos, PRIMERO) : PRIMERO; $1('#lista').innerHTML = ''; puestos = 0; sumarTramo(antes);
  const fam = uno(RES.familias.size, 'familia', 'familias');
  $1('#cuenta').innerHTML = !RES.socios ? '<b>Nadie coincide con esa búsqueda.</b><span>Probá solo con el apellido o quitá algún filtro.</span>'
    : `<b class="num">${E.todos ? uno(RES.socios, 'socio', 'socios') : `${uno(RES.socios, 'socio debe', 'socios deben')} ${plata(RES.debe)}`}</b>${E.todos ? `<span>${fam}</span>` : ''}`;
  const act = activos(); $1('#activos').innerHTML = act.map(([k, t]) => `<button data-quitar="${k}" aria-label="Quitar filtro ${t}">${t}${ico('x', 16)}</button>`).join('');
  $1('#nfiltros').textContent = act.length ? ` (${act.length})` : '';
  marcarBarra();
}
const activos = () => [E.d !== '' && ['d', DISCIPLINAS[E.d].nombre], E.c !== '' && ['c', CATS[E.c].nombre], E.anio && ['anio', `Nacidos en ${E.anio}`], E.meses && ['meses', E.meses === '4' ? 'Debe 4 meses o más' : `Debe ${uno(+E.meses, 'mes', 'meses')}`], E.aviso && ['aviso', { sin: 'Sin avisar', promesa: 'Promesa vencida', sintel: 'Sin teléfono' }[E.aviso]]].filter(Boolean);
const elegidasConDeuda = () => [...E.elegidas].map(i => BASE.familias[i]).filter(f => f.debe);
function marcarBarra() {
  $$('#lista [data-fam]').forEach(i => i.closest('.fila').classList.toggle('si', i.checked));
  const s = elegidasConDeuda(), todas = RES.familias.size && [...RES.familias].every(f => E.elegidas.has(f.id)), b = $1('#todas');
  b.hidden = !RES.socios || E.todos; b.dataset.todas = todas ? 1 : ''; b.textContent = todas ? 'Quitar la selección' : RES.familias.size === 1 ? 'Elegir a la familia' : `Elegir las ${num(RES.familias.size)} familias`;
  $1('#barra').hidden = !s.length;
  if (s.length) $1('#barra').innerHTML = `<p><b class="num">${uno(s.length, 'familia', 'familias')}</b><span class="num">En total deben ${plata(s.reduce((a, f) => a + f.debe, 0))}</span></p><button class="enlace" data-hace="soltar">Quitar</button><button class="principal" data-hace="avisar">Avisar</button>`;
}
const opciones = (o, v) => o.map(([a, t]) => `<option value="${a}"${String(a) === String(v) ? ' selected' : ''}>${t}</option>`).join('');
function camposFiltro() {
  const cats = CATS.filter(c => E.d === '' || c.d === +E.d), anios = E.c !== '' ? [...CATS[E.c].anios].reverse() : [...new Set(cats.flatMap(c => c.anios))].sort((a, b) => b - a);
  const catOps = E.d === '' ? DISCIPLINAS.map(d => `<optgroup label="${d.nombre}">${opciones(cats.filter(c => c.d === d.i).map(c => [c.i, c.nombre]), E.c)}</optgroup>`).join('') : opciones(cats.map(c => [c.i, c.nombre]), E.c);
  const campo = (k, t, o) => `<label class="campo"><span>${t}</span><select data-f="${k}">${o}</select></label>`;
  return campo('d', 'Disciplina', opciones([['', 'Todas'], ...DISCIPLINAS.map(d => [d.i, d.nombre])], E.d))
    + campo('c', 'Categoría', `<option value="">Todas</option>${catOps}`)
    + campo('anio', 'Año de nacimiento', opciones([['', 'Todos'], ...anios.map(a => [a, a])], E.anio))
    + campo('meses', 'Meses que debe', opciones([['', 'Cualquiera'], [1, '1 mes'], [2, '2 meses'], [3, '3 meses'], [4, '4 o más']], E.meses))
    + campo('aviso', 'Aviso', opciones([['', 'Cualquiera'], ['sin', 'Sin avisar'], ['promesa', 'Promesa vencida'], ['sintel', 'Sin teléfono']], E.aviso))
    + campo('orden', 'Orden', opciones([['deuda', 'Mayor deuda'], ['meses', 'Más meses'], ['nombre', 'Apellido']], E.orden))
    + `<label class="llave"><input type="checkbox" data-f="porFamilia"${E.porFamilia ? ' checked' : ''}><span class="caja">${ico('si', 18)}</span>Juntar por familia</label>`;
}
const refrescarCampos = () => $$('.campos').forEach(c => { if (!ancho.matches && c.matches('.en-linea')) return; const foco = c.contains(document.activeElement) && document.activeElement.dataset.f; c.innerHTML = camposFiltro(); if (foco) $1(`[data-f="${foco}"]`, c)?.focus(); });
function verLista() {
  if ($1('#lista')) return;
  $1('#p-lista').innerHTML = `<header class="banda fina"><div class="busca-fila"><label class="busca">${ico('busca')}<span class="oculto">Buscar por nombre, familia o número de socio</span><input id="q" type="search" placeholder="Nombre o número" autocomplete="off" enterkeyhint="search"></label><button class="abre-filtros" data-hace="filtros">${ico('filtro')}<span>Filtros<span id="nfiltros"></span></span></button></div></header>
  <div class="campos en-linea"></div><div class="titulo"><h1 tabindex="-1"></h1><p id="cuenta" role="status"></p><div id="activos"></div><button id="todas" class="enlace"></button></div>
  <ol id="lista"></ol><button id="mas" class="secundario"></button><p class="teclas"><kbd>/</kbd> buscar <kbd>↑</kbd><kbd>↓</kbd> recorrer <kbd>espacio</kbd> elegir <kbd>P</kbd> registrar pago</p>`;
  refrescarCampos();
}

/* ---------- Ficha ---------- */
function movimientos(f) {
  const L = [];
  f.socios.forEach(x => x.ins.forEach(i => i.cas.forEach((k, m) => {
    if (k.e === 'N' || k.e === 'B') return;
    const q = `${MESES[m]}, ${DISCIPLINAS[i.d].nombre.toLowerCase()} de ${x.nombre}`, previo = k.previo?.monto || 0;
    L.push([m, 1, `Cuota de ${q}`, k.total, 0]);
    if (k.e === 'X') return void L.push([m, k.dia, `Anulación: cuota de ${q}`, -k.total, 0]);
    if (previo) L.push([k.previo.m, k.previo.dia, `Pago de una parte: ${q}`, 0, previo]);
    if (k.dia) L.push([k.mesPago ?? m, k.dia, `Pago${k.e === 'A' ? ' de una parte' : ''}: ${q}`, 0, k.total - k.debe - previo]);
  })));
  L.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[4] - b[4]); let s = 0; return L.map(l => [...l, s += l[3] - l[4]]);
}
const notaAnulados = x => x.ins.flatMap(i => i.cas.map((k, m) => k.e === 'X' ? `<p class="nota"><b>Se anuló la cuota de ${MESES[m]}.</b> ${k.motivo}. La anuló Silvia Roldán el ${k.dia}/${m + 1}.</p>` : '')).join('');
function verFicha(nuevos) {
  const p = $1('#p-ficha'), x = BASE.socios[E.socio];
  if (!x) { p.innerHTML = '<div class="vacia"><p>Elegí un socio de la lista para ver su libreta.</p></div>'; return; }
  const f = x.fam, mov = movimientos(f).reverse().slice(0, 9);
  p.innerHTML = `<header class="banda fina ficha-cab"><a class="volver" href="#/${E.todos ? 'socios' : 'deudores'}" aria-label="Volver a la lista">${ico('vuelve', 26)}</a><div><h1 tabindex="-1">${x.nombre} ${f.apellido}</h1><p class="num">Socio ${x.nro}, nació en ${x.anio}</p></div></header>
  <div class="ficha">${f.socios.length > 1 ? `<nav class="familia" aria-label="Familia ${f.apellido}">${f.socios.map(s => `<a href="#/socio/${s.id}"${s === x ? ' aria-current="page"' : ''}><b>${s.nombre}</b><span class="num">${s.debe ? plata(s.debe) : 'al día'}</span></a>`).join('')}</nav>` : ''}
  <div class="debe-fam"><p>${f.debe ? `<span>${f.socios.length > 1 ? 'La familia debe' : 'Debe'}</span><b class="num">${plata(f.debe)}</b>` : '<span>No debe nada</span><b>Al día</b>'}</p><p class="resp">Paga ${f.tutor}<br>${f.tel ? `<span class="num">${f.tel}</span>` : 'Sin teléfono'}${f.debe && f.tel ? `<br>${avisoDe(f)}` : ''}</p></div>
  ${f.debe ? `<div class="acciones"><button class="principal" data-hace="cobrar">Registrar pago</button><button class="secundario" data-hace="avisar-uno"${f.tel ? '' : ' disabled'}>${f.tel ? `Escribirle a ${f.tutor}` : 'Sin teléfono'}</button></div>` : ''}
  <h2>Libreta 2026</h2>${libreta(x, nuevos)}${leyenda(x)}${notaAnulados(x)}
  <h2>Movimientos de la familia</h2><table class="mov"><thead><tr><th>Fecha</th><th>Detalle</th><th class="d">Importe</th><th class="d">Saldo</th></tr></thead><tbody>${mov.map(l => { const n = l[3] - l[4]; return `<tr><td class="num">${l[1]}/${l[0] + 1}</td><td>${l[2]}</td><td class="d num">${n < 0 ? '−' : ''}${plata(Math.abs(n))}</td><td class="d num"><b>${plata(l[5])}</b></td></tr>`; }).join('')}</tbody></table></div>`;
}

/* ---------- El club ---------- */
function verClub() {
  $1('#p-club').innerHTML = `<header class="banda fina"><h1 tabindex="-1">El club</h1></header><div class="club-form"><h2>Colores</h2><p>Con uno alcanza. Si no elegís el segundo, lo calculamos.</p>
  <label class="color"><input type="color" data-color="1" value="${E.club[1]}"><span>Color principal</span></label><label class="color"><input type="color" data-color="2" value="${E.club[2] || tema(E.club[1]).c2}"><span>Segundo color<small>${E.club[2] ? 'Elegido por el club' : 'Calculado a partir del principal'}</small></span></label>${E.club[2] ? '<button class="enlace" data-hace="sin-segundo">Quitar el segundo color</button>' : ''}
  <h2>Carnet</h2><label class="llave"><input type="checkbox" data-bloqueo${E.bloqueo ? ' checked' : ''}><span class="caja">${ico('si', 18)}</span>Avisar en el carnet si el socio debe</label><p>Si no lo tildás, el carnet funciona igual aunque deba.</p></div>`;
}

/* ---------- Socio ---------- */
let miNuevos = new Set();
const pestanias = (f, conDeuda) => f.socios.map((s, i) => `<button data-pestania="${i}"${i === E.pestania ? ' aria-current="true"' : ''}><b>${s.nombre}</b>${conDeuda ? `<span class="num">${s.debe ? plata(s.debe) : 'al día'}</span>` : ''}</button>`).join('');
function verMio() {
  const f = MIA(), x = f.socios[E.pestania];
  $1('#p-mio').innerHTML = `<header class="banda mia"><p class="club">${sigla()}<span>${E.club[0]}</span></p><h1 tabindex="-1">${f.debe ? `<small>Tu familia debe</small><span class="num">${plata(f.debe)}</span>` : '<small>Familia Benítez</small><span>Al día</span>'}</h1>${f.debe ? '<a class="principal" href="#/pagar">Pagar</a>' : ''}</header>
  <nav class="familia" aria-label="Tu familia">${pestanias(f, true)}</nav><div class="ficha">${libreta(x, miNuevos)}${leyenda(x)}${notaAnulados(x)}</div>`;
}
const deudasDe = f => f.socios.flatMap(x => x.ins.flatMap((i, j) => i.cas.map((k, m) => k.debe ? { x, i, j, k, m } : null))).filter(Boolean).sort((a, b) => a.m - b.m);
function verPagar() {
  const f = MIA(), L = deudasDe(f); if (!L.length) return void (location.hash = '#/mio');
  $1('#p-pagar').innerHTML = `<header class="banda fina ficha-cab"><a class="volver" href="#/mio" aria-label="Volver al inicio">${ico('vuelve', 26)}</a><h1 tabindex="-1">¿Qué querés pagar?</h1></header>
  <ul class="cuotas">${L.map((c, n) => `<li><label><input type="checkbox" checked data-cuota="${n}"><span class="caja">${ico('si', 18)}</span><span><b>${mayus(MESES[c.m])}, ${c.x.nombre}</b><small>${DISCIPLINAS[c.i.d].nombre}${c.k.e === 'A' ? `. Ya pagaste ${plata(c.k.total - c.k.debe)}` : c.i.beca ? `. Con beca del ${c.i.beca} %` : ''}</small></span><b class="num">${plata(c.k.debe)}</b></label></li>`).join('')}</ul>
  <div class="pagar-pie"><p><span>Total</span><b class="num" id="total">${plata(f.debe)}</b></p><button class="principal" data-hace="pagar-mp">Pagar con Mercado Pago</button><small>La plata va directo a la cuenta del club.</small></div>`;
}
function verRecibos() {
  const por = new Map();
  MIA().socios.forEach(x => x.ins.forEach(i => i.cas.forEach((k, m) => {
    if (!k.dia || k.e === 'X') return;
    const pone = (mes, dia, monto, medio) => { const c = `${mes}.${dia}`, g = por.get(c) || { mes, dia, monto: 0, medio, que: new Set() }; g.monto += monto; g.que.add(`${x.nombre}, ${DISCIPLINAS[i.d].nombre.toLowerCase()}`); por.set(c, g); };
    if (k.previo) pone(k.previo.m, k.previo.dia, k.previo.monto, 'Efectivo');
    pone(k.mesPago ?? m, k.dia, k.total - k.debe - (k.previo?.monto || 0), k.medio || 'Efectivo');
  })));
  const L = [...por.values()].sort((a, b) => b.mes - a.mes || b.dia - a.dia);
  $1('#p-recibos').innerHTML = `<header class="banda fina"><h1 tabindex="-1">Recibos</h1></header><ol class="recibos">${L.map((g, n) => `${!n || L[n - 1].mes !== g.mes ? `<li class="corte"><h2>${mayus(MESES[g.mes])}</h2></li>` : ''}<li><i class="sello">${g.dia}</i><span><b class="num">${plata(g.monto)}</b><small>${[...g.que].join('. ')}</small><small>${g.medio}</small></span><button class="enlace" data-hace="fuera" aria-label="Descargar recibo del ${g.dia} de ${MESES[g.mes]}">Descargar</button></li>`).join('')}</ol>`;
}
const qr = n => { const [s, d] = QRS[n]; return `<svg class="qr" viewBox="-3 -3 ${s + 6} ${s + 6}" role="img" aria-label="Código QR del socio ${n}" shape-rendering="crispEdges"><path fill="#fff" d="M-3-3h${s + 6}v${s + 6}h-${s + 6}z"/><path d="${d}" fill="#000"/></svg>`; };
function verCarnet() {
  const f = MIA(), x = f.socios[E.pestania];
  $1('#p-carnet').innerHTML = `<div class="carnet"><p class="club">${sigla()}<span>${E.club[0]}</span></p><h1 tabindex="-1">${x.nombre}<br>${f.apellido}</h1><dl><div><dt>Socio</dt><dd class="num">${x.nro}</dd></div>${x.ins.map(i => `<div><dt>${DISCIPLINAS[i.d].nombre}</dt><dd>${CATS[i.c].nombre}</dd></div>`).join('')}</dl>${qr(x.nro)}${E.bloqueo && x.debe ? '<p class="ojo">Tiene cuotas pendientes. Pasá por la secretaría.</p>' : ''}</div>
  <nav class="familia" aria-label="Carnet de">${pestanias(f)}</nav>`;
}

/* ---------- Diálogos ---------- */
const dlg = () => $1('#dialogo');
function abrir(titulo, html) { dlg().innerHTML = `<form method="dialog"><header><h2>${titulo}</h2><button class="cierra" value="" aria-label="Cerrar" type="button" data-hace="cerrar">${ico('x')}</button></header>${html}</form>`; dlg().showModal(); }
const decir = t => { const a = $1('#aviso'); a.textContent = t; a.classList.remove('va'); void a.offsetWidth; a.classList.add('va'); };
function dialogoAvisar(fams) {
  const con = fams.filter(f => f.tel), sin = fams.length - con.length, f = con[0]; dlg().fams = con;
  if (!f) return abrir('No se puede avisar', '<p>Ninguna de las familias elegidas tiene teléfono cargado. Pedilo en la secretaría y cargalo en la ficha.</p>');
  abrir(con.length === 1 ? `Escribirle a ${f.tutor}` : `Avisar a ${num(con.length)} familias`, `<p class="muestra">Hola ${f.tutor}, te escribimos de ${E.club[0]}. Tenés pendiente ${plata(f.debe)} de cuotas. Podés verlo y pagarlo desde la app. ¡Gracias!</p>
  ${con.length > 1 || sin ? `<p>${con.length > 1 ? 'Cada familia recibe su nombre y su importe. ' : ''}${sin ? `${sin === 1 ? 'Una familia no tiene teléfono y queda afuera' : `${num(sin)} familias no tienen teléfono y quedan afuera`}.` : ''}</p>` : ''}<button class="principal" data-hace="avisar-ok">Preparar ${uno(con.length, 'mensaje', 'mensajes')}</button>`);
}
function dialogoCobrar(f) {
  dlg().fam = f;
  abrir('Registrar pago', `<p>La familia ${f.apellido} debe ${plata(f.debe)}.</p><label class="campo"><span>Importe recibido</span><input id="importe" inputmode="numeric" class="num" value="${num(f.debe)}"></label><fieldset><legend>Cómo pagó</legend>${['Efectivo', 'Transferencia'].map((m, i) => `<label class="llave"><input type="radio" name="medio" value="${m}"${i ? '' : ' checked'}><span class="caja redonda"></span>${m}</label>`).join('')}</fieldset><p>Si no alcanza para todo, se descuenta primero de la cuota más vieja.</p><button class="principal" data-hace="cobrar-ok">Registrar pago</button>`);
  $1('#importe').select();
}
// Aplica un importe a las cuotas dadas, de la más vieja a la más nueva.
function aplicar(f, monto, medio, lista = deudasDe(f)) {
  const nuevos = new Set();
  for (const { x, j, k, m } of lista) {
    if (monto <= 0) break; const va = Math.min(monto, k.debe); monto -= va;
    if (k.e === 'A') k.previo = { m: k.mesPago ?? m, dia: k.dia, monto: k.total - k.debe };
    k.debe -= va; k.dia = HOY.d; k.mesPago = HOY.m; k.medio = medio; k.e = k.debe ? 'A' : 'P'; nuevos.add(`${x.id}.${j}.${m}`);
  }
  recalcular(f); return nuevos;
}

/* ---------- Rutas ---------- */
const NAV = { admin: [['inicio', 'Inicio', 'inicio'], ['deudores', 'Deudores', 'deudas'], ['socios', 'Socios', 'socios'], ['club', 'El club', 'club']], socio: [['mio', 'Inicio', 'inicio'], ['recibos', 'Recibos', 'recibo'], ['carnet', 'Carnet', 'carnet']] };
const VER = { inicio: verInicio, club: verClub, mio: verMio, pagar: verPagar, recibos: verRecibos, carnet: verCarnet };
const DE_LISTA = ['deudores', 'socios', 'socio'], ancho = matchMedia('(min-width:1000px)');
let actual = '', alturaLista = 0;
function ruta() {
  let [, r = 'inicio', id] = location.hash.split('/'); if (!VER[r] && !DE_LISTA.includes(r)) r = 'inicio';
  const antes = actual, deLista = DE_LISTA.includes(r), rol = NAV.socio.some(n => n[0] === r) || r === 'pagar' ? 'socio' : 'admin';
  if (antes === 'deudores' || antes === 'socios') alturaLista = window.scrollY;
  actual = r; document.body.dataset.rol = rol; document.body.dataset.ruta = r;
  let ver = r;
  if (deLista) {
    verLista(); const vacia = !$1('#lista').children.length;
    if (r === 'socio') { E.socio = +id; if (vacia) listar(); }
    else { const t = r === 'socios', cambia = E.todos !== t; E.todos = t; if (cambia || vacia) { listar(); alturaLista = 0; } if (!ancho.matches) E.socio = null; }
    if (ancho.matches && !BASE.socios[E.socio]) E.socio = RES.filas[0]?.xs[0].id ?? null;
    $1('#p-lista h1').textContent = E.todos ? 'Socios' : 'Deudores';
    $$('#lista [aria-current]').forEach(a => a.removeAttribute('aria-current')); $1(`#lista [data-id="${E.socio}"]`)?.setAttribute('aria-current', 'true');
    verFicha(); ver = ancho.matches ? 'doble' : r === 'socio' ? 'ficha' : 'lista';
  } else VER[r]();
  const marca = { socio: E.todos ? 'socios' : 'deudores', pagar: 'mio' }[r] || r;
  $1('#nav').innerHTML = `<p class="club">${sigla()}<span>${E.club[0]}</span></p>${NAV[rol].map(([h, t, i]) => `<a href="#/${h}"${h === marca ? ' aria-current="page"' : ''}>${ico(i)}<span>${t}</span></a>`).join('')}`;
  $$('main>section').forEach(s => s.hidden = !(s.id === 'p-' + ver || (ver === 'doble' && /lista|ficha/.test(s.id))));
  $1('#barra').hidden = ver === 'ficha' || !deLista || !elegidasConDeuda().length;
  window.scrollTo(0, ver === 'lista' && antes === 'socio' ? alturaLista : 0);
  if (antes && antes !== r && !ancho.matches) $1(`#p-${ver} h1`)?.focus({ preventScroll: true });
}

/* ---------- Eventos ---------- */
let luego;
function irADeudores(f) {
  Object.assign(E, { q: '', d: '', c: '', anio: '', meses: '', aviso: '', todos: false, socio: null, ...f });
  verLista(); $1('#q').value = ''; listar(); refrescarCampos(); location.hash = '#/deudores';
}
const HACE = {
  cerrar: () => dlg().close(),
  filtros: () => abrir('Filtros', `<div class="campos">${camposFiltro()}</div><button class="principal" id="ver-n" data-hace="cerrar">Ver ${uno(RES.socios, 'socio', 'socios')}</button>`),
  soltar: () => { E.elegidas.clear(); $$('#lista [data-fam]').forEach(i => i.checked = false); marcarBarra(); },
  avisar: () => dialogoAvisar(elegidasConDeuda()),
  'avisar-uno': () => dialogoAvisar([BASE.socios[E.socio].fam]),
  cobrar: () => dialogoCobrar(BASE.socios[E.socio].fam),
  'avisar-ok': () => { const F = dlg().fams; F.forEach(f => f.aviso = { t: 'avisado', hoy: 1 }); E.elegidas.clear(); listar(true); if (E.socio != null) verFicha(); decir(uno(F.length, 'mensaje preparado', 'mensajes preparados')); },
  'cobrar-ok': () => { const f = dlg().fam, n = Math.min(f.debe, +$1('#importe').value.replace(/\D/g, '')); if (!n) return; const nuevos = aplicar(f, n, $1('[name=medio]:checked').value); listar(true); verFicha(nuevos); decir(`Pago registrado: ${plata(n)}`); },
  'pagar-mp': () => { const f = MIA(), L = deudasDe(f), el = $$('[data-cuota]:checked').map(i => L[i.dataset.cuota]), n = el.reduce((a, c) => a + c.k.debe, 0); if (!n) return; miNuevos = aplicar(f, n, 'Mercado Pago', el); E.pestania = f.socios.indexOf(el[0].x); $1('#lista') && ($1('#lista').innerHTML = ''); location.hash = '#/mio'; decir(`Pagaste ${plata(n)}. El recibo ya está en Recibos.`); },
  'sin-segundo': () => { E.club = [E.club[0], E.club[1], '']; pintarClub(); verClub(); },
  fuera: () => decir('La descarga no es parte de este prototipo'),
};
document.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return; const s = b.dataset;
  if (b.closest('dialog') && s.hace !== 'cerrar') e.preventDefault();
  if (s.tarea) return s.tarea === '#fuera' ? decir('Transferencias no es parte de este prototipo') : irADeudores({ aviso: s.tarea });
  if (s.cat) return irADeudores({ d: String(CATS[s.cat].d), c: s.cat });
  if (s.disc) return irADeudores({ d: s.disc });
  if (s.quitar) { E[s.quitar] = ''; if (s.quitar === 'd') E.c = ''; refrescarCampos(); return listar(); }
  if (s.pestania) { E.pestania = +s.pestania; miNuevos = new Set(); VER[actual](); return $1(`main>section:not([hidden]) [data-pestania="${s.pestania}"]`).focus({ preventScroll: true }); }
  if (b.id === 'mas') return sumarTramo();
  if (b.id === 'todas') { RES.familias.forEach(f => s.todas ? E.elegidas.delete(f.id) : E.elegidas.add(f.id)); $$('#lista [data-fam]').forEach(i => i.checked = E.elegidas.has(+i.dataset.fam)); return marcarBarra(); }
  if (!s.hace) return;
  HACE[s.hace](); if (/-ok$/.test(s.hace)) dlg().close();
});
document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'q') { E.q = t.value; if (!ancho.matches && window.scrollY) window.scrollTo(0, 0); listar(); }
  if (t.dataset.color) { E.club = [E.club[0], t.dataset.color === '1' ? t.value : E.club[1], t.dataset.color === '2' ? t.value : E.club[2]]; pintarClub(); }
});
document.addEventListener('change', e => {
  const t = e.target, s = t.dataset;
  if (s.f) {
    E[s.f] = t.type === 'checkbox' ? t.checked : t.value; if (s.f === 'd') E.c = ''; if (s.f === 'd' || s.f === 'c') E.anio = '';
    // Con el diálogo abierto alcanza con el conteo; la lista de atrás se dibuja un momento después.
    if (dlg().open) { filtrar(); clearTimeout(luego); luego = setTimeout(listar, 120); } else listar();
    if (s.f === 'd' || s.f === 'c') refrescarCampos(); const v = $1('#ver-n'); if (v) v.textContent = `Ver ${uno(RES.socios, 'socio', 'socios')}`;
  }
  if (s.fam) { E.elegidas[t.checked ? 'add' : 'delete'](+s.fam); marcarBarra(); }
  if (s.cuota) { const L = deudasDe(MIA()), n = $$('[data-cuota]:checked').reduce((a, i) => a + L[i.dataset.cuota].k.debe, 0); $1('#total').textContent = plata(n); $1('[data-hace=pagar-mp]').disabled = !n; }
  if ('bloqueo' in s) E.bloqueo = t.checked;
  if (s.color) verClub();
  if (t.id === 'demo-club') { E.club = CLUBES[t.value]; pintarClub(); ruta(); }
  if (t.id === 'demo-n') { BASE = generar(+t.value); ordenar(); E.socio = null; E.elegidas.clear(); if ($1('#lista')) listar(); ruta(); }
  if (t.id === 'demo-rol') location.hash = t.value;
});
document.addEventListener('keydown', e => {
  if (!ancho.matches || dlg().open || !DE_LISTA.includes(actual)) return;
  const t = e.target, escribe = t.matches('input:not([type=checkbox]),select');
  if (e.key === '/' && !escribe) { e.preventDefault(); return $1('#q').focus(); }
  if (e.key === 'Escape' && t.id === 'q') { E.q = t.value = ''; return listar(); }
  if (e.ctrlKey || e.metaKey || e.altKey || (escribe && t.id !== 'q')) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault(); const R = $$('#lista .renglon'), i = escribe ? -1 : R.findIndex(a => +a.dataset.id === E.socio), b = R[Math.max(0, Math.min(R.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]; if (!b) return;
    if (b === R.at(-1) && puestos < RES.filas.length) sumarTramo();
    b.focus(); history.replaceState(0, '', b.hash); ruta();
  }
  if (e.key === ' ' && t.matches('.renglon')) { e.preventDefault(); $1('[data-fam]', t.closest('.fila'))?.click(); }
  if (e.key.toLowerCase() === 'p' && !escribe && BASE.socios[E.socio]?.fam.debe) { e.preventDefault(); dialogoCobrar(BASE.socios[E.socio].fam); }
});
addEventListener('hashchange', ruta); ancho.addEventListener('change', () => { ruta(); refrescarCampos(); });

document.body.innerHTML = `${PARAM.has('captura') ? '' : `<div class="demo"><label>Ver como <select id="demo-rol"><option value="#/inicio">Administración</option><option value="#/mio">Socio</option></select></label><label>Socios <select id="demo-n">${opciones([[60, '60'], [1800, '1.800'], [3000, '3.000']], BASE.socios.length)}</select></label><label>Color <select id="demo-club">${opciones([['azul', 'Azul y rojo'], ['rojo', 'Rojo solo'], ['amarillo', 'Amarillo solo'], ['blanco', 'Blanco solo']], PARAM.get('club') || 'azul')}</select></label></div>`}
<div class="app"><nav id="nav" aria-label="Principal"></nav><main>${['inicio', 'lista', 'ficha', 'club', 'mio', 'pagar', 'recibos', 'carnet'].map(p => `<section id="p-${p}" hidden></section>`).join('')}</main><div id="barra" hidden></div></div><dialog id="dialogo"></dialog><p id="aviso" role="status"></p>`;
pintarClub(); ruta();
