// Dirección A: la camiseta. La categoría es el número de la espalda.
const TORSO = 'M66 8Q100 24 134 8L164 20L198 66L166 90L154 78V206H46V78L34 90L2 66L36 20Z';
let uid = 0;
function camiseta({ arriba = '', numero, lleno = 1, clase = '', etiqueta }) {
  const i = 'k' + uid++, y = 206 - 198 * lleno, largo = numero.length;
  const cuerpo = numero.length > 4 ? Math.min(46, 300 / numero.length) : 74;
  const patron = { banda: `<path d="M28 4L64 4L176 206H136Z" fill="${T.c2}"/>`, aro: `<path d="M0 92H200V158H0Z" fill="${T.c2}"/>`,
    bastones: [54, 90, 126].map(x => `<path d="M${x} 0h20v210h-20z" fill="${T.c2}"/>`).join('') }[club.camiseta];
  const letras = (relleno, borde) => `<g fill="${relleno}" ${borde ? `stroke="${borde}" stroke-width="7" paint-order="stroke" stroke-linejoin="round"` : ''} text-anchor="middle"><text x="100" y="62" class="k-nombre">${arriba}</text><text x="100" y="${largo > 4 ? 141 : 151}" class="k-num" font-size="${cuerpo}">${numero}</text></g>`;
  const frente = { banda: [T.on1, T.c1], aro: null, bastones: ['#17150F', '#FFFFFF'] }[club.camiseta];
  const vestida = club.camiseta === 'aro'
    ? `<text x="100" y="62" class="k-nombre" fill="${T.on1}" text-anchor="middle">${arriba}</text><text x="100" y="${largo > 4 ? 139 : 151}" class="k-num" font-size="${cuerpo}" fill="${T.c1}" text-anchor="middle">${numero}</text>`
    : letras(frente[0], frente[1]);
  return `<svg class="camiseta ${clase}" viewBox="0 0 200 214" ${etiqueta ? `role="img" aria-label="${etiqueta}"` : 'aria-hidden="true"'}>
    <defs><clipPath id="${i}t"><path d="${TORSO}"/></clipPath><clipPath id="${i}l"><rect class="nivel" x="0" y="${y}" width="200" height="${214 - y}"/></clipPath></defs>
    ${lleno < 1 ? `<path d="${TORSO}" fill="${lum(T.c1) > .8 ? T.suave : '#fff'}"/>${letras('#17150F')}` : ''}
    <g clip-path="url(#${i}l)"><g clip-path="url(#${i}t)"><path d="M0 0h200v214H0z" fill="${T.c1}"/>${patron}</g>${vestida}</g>
    <path d="${TORSO}" fill="none" stroke="${T.tinta}" stroke-width="3.500" stroke-linejoin="round"/>
    <path d="M66 8Q100 40 134 8" fill="none" stroke="${T.tinta}" stroke-width="3.500"/></svg>`;
}
const navA = (items, activo) => `<nav class="nav n${items.length}" aria-label="Principal">${items.map(([t, i]) => `<a href="#" ${t === activo ? 'aria-current="page"' : ''}>${ico(i)}<span>${t}</span></a>`).join('')}</nav>`;
const NAV_SOCIO = [['Inicio', 'inicio'], ['Pagos', 'pagos'], ['Carnets', 'carnet']];
const NAV_ADMIN = [['Inicio', 'inicio'], ['Socios', 'socios'], ['Deudas', 'cobrar'], ['Cuotas', 'cuotas'], ['Más', 'mas']];

const socio = () => `
<header class="paño">
  <div class="fila"><b>${club.nombre}</b><a class="yo" href="#">Diego</a></div>
  <h1><span>Tu familia debe</span><strong class="num" style="--n:${$(67000).length}">${$(67000)}</strong></h1>
  <p>Noviembre y diciembre. Venció el 10/12.</p>
</header>
<main class="vestuario">
  <h2 class="oculto">Tus hijos en el club</h2>
  <ul class="percha">${FAMILIA.slice(0, 2).map(p => `<li>
    ${camiseta({ arriba: p.nombre, numero: p.anio, etiqueta: `Camiseta de ${p.nombre}, categoría ${p.anio}` })}
    <p class="puesto">${p.disciplina} ${p.categoria.toLowerCase()}</p>
    <label class="elige"><input type="checkbox" checked data-monto="${p.debe.length * p.cuota}"><span class="caja">${ico('tilde', 20)}</span>
      <span><b class="num">${$(p.debe.length * p.cuota)}</b><small>${p.debe.length > 1 ? 'Debe nov y dic' : 'Debe diciembre'}</small></span></label>
  </li>`).join('')}</ul>
  <p class="aldia"><b>Diego, socio 1482</b><span>${ico('tilde', 20)} Cuota social al día</span></p>
  <a class="ir" href="#">${ico('qr', 28)}<span>Mostrar carnets en la entrada</span>${ico('flecha', 20)}</a>
  <h2 class="t">Lo que pagaste</h2>
  <ul class="pagos">${PAGOS.map(p => `<li><b class="dia num">${p.d}<small>${p.m}</small></b><span>${p.que}<small>${p.medio}</small></span><b class="num">${$(p.monto)}</b></li>`).join('')}</ul>
</main>
<div class="pie"><button class="pagar" data-pagar><span>Pagar</span><span class="num" data-total>${$(67000)}</span></button>${navA(NAV_SOCIO, 'Inicio')}</div>`;

const pared = (sel) => DISCIPLINAS.map(d => `<section class="pared"><h2><b>${d.n}</b><span class="num">${suma(d, 2)} de ${suma(d, 1)} pagaron</span></h2>
  <ul>${d.cat.map(([c, n, p]) => `<li><a href="#" ${sel === c && d.n === 'Fútbol' ? 'aria-current="true"' : ''}>${camiseta({ numero: c, lleno: p / n })}<span class="num">${n - p === 1 ? 'Debe 1' : `Deben ${n - p}`}</span></a></li>`).join('')}</ul></section>`).join('');

const inicio = () => `
<header class="barra"><b>${club.corto}</b><a class="yo" href="#">Silvia, tesorera</a></header>
<main class="adm">
  <h1 class="mes" style="--p:73.6%"><span class="oculto">Diciembre: pagaron 172 de 233 socios</span><span aria-hidden="true">diciembre</span></h1>
  <p class="resumen"><b class="num">${$(MES.cobrado)}</b> cobrados.<br>Faltan <b class="num">${$(MES.falta)}</b> de 61 socios.</p>
  <a class="tarea" href="#"><span>Hay <b>4 transferencias</b> sin nombre por ${$(88000)}</span><span class="hacer">Ver de quién son</span></a>
  <p class="clave">Cada camiseta se llena a medida que paga la categoría. Tocá una para ver quién falta.</p>
  ${pared()}
</main>
<div class="pie"><button class="pagar"><span>Registrar un pago</span>${ico('mas1')}</button>${navA(NAV_ADMIN, 'Inicio')}</div>`;

const filaDeudor = d => `<li class="m${d.meses}"><b class="meses num" aria-label="Debe ${d.meses} ${d.meses > 1 ? 'meses' : 'mes'}">${d.meses}</b>
  <a href="#" class="quien"><b>${d.apellido}, ${d.nombre}</b><small>${d.cuales.join(', ')}</small><small class="av">${d.aviso}</small></a>
  <b class="num monto">${$(d.monto)}</b>
  ${d.aviso === 'Sin teléfono' ? `<button class="msj vacio" aria-label="Agregar teléfono de ${d.tutor}">${ico('mas1')}</button>` : `<button class="msj" aria-label="Escribirle a ${d.tutor}">${ico('mensaje')}</button>`}</li>`;
const deudores = () => `
<header class="paño corta">
  <div class="fila"><b>Deudores</b><a class="yo" href="#">Quitar filtros</a></div>
  <div class="filtro"><div>
    <button aria-label="Disciplina: Fútbol">Fútbol ${ico('abajo', 20)}</button><button aria-label="Nivel: infantil">Infantil ${ico('abajo', 20)}</button></div>
    <button class="cat" aria-label="Categoría: 2012">${camiseta({ numero: '2012', lleno: 13 / 22 })}</button></div>
</header>
<main class="lista"><p class="suma"><b class="num">9 de 22</b> deben <b class="num">${$(DEUDA_2012)}</b></p>
  <div class="cab"><span>Meses</span><span>Jugador</span><span>Deuda</span></div>
  <ol class="formacion">${DEUDORES.map(filaDeudor).join('')}</ol></main>
<div class="pie"><button class="pagar"><span>Avisar a los 8 con teléfono</span>${ico('mensaje')}</button>${navA(NAV_ADMIN, 'Deudas')}</div>`;

const escritorio = () => `
<aside class="lateral"><b class="club">${club.nombre}</b><nav aria-label="Principal">${['Inicio', 'Socios', 'Deudas', 'Cuotas', 'Transferencias', 'Precios', 'El club'].map(t => `<a href="#" ${t === 'Deudas' ? 'aria-current="page"' : ''}>${t}${t === 'Transferencias' ? '<em class="num">4</em>' : ''}</a>`).join('')}</nav><p>Silvia Roldán<br>Tesorera</p></aside>
<main class="mesa">
  <section class="muro"><h1>¿Quién falta en diciembre?</h1>${pared('2012')}</section>
  <section class="plantel"><header><div><h2>Fútbol infantil, 2012</h2><p><b class="num">9 de 22</b> deben <b class="num">${$(DEUDA_2012)}</b></p></div><button class="pagar"><span>Avisar a los 8 con teléfono</span></button></header>
  <table><thead><tr><th>Meses</th><th>Jugador</th><th>A quién se le cobra</th><th>Último aviso</th><th class="d">Deuda</th><th><span class="oculto">Acciones</span></th></tr></thead>
  <tbody>${DEUDORES.map(d => `<tr class="m${d.meses}"><td class="meses num">${d.meses}</td><td><b>${d.apellido}, ${d.nombre}</b><small>${d.cuales.join(', ')}</small></td><td>${d.tutor}</td><td>${d.aviso}</td><td class="d num"><b>${$(d.monto)}</b></td><td><button class="cobro">Registrar pago</button></td></tr>`).join('')}</tbody></table></section>
</main>`;
montar({ socio, inicio, deudores, escritorio });
