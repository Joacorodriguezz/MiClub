// Datos inventados y utilidades compartidas por las tres direcciones.
const CLUBES = {
  ceibos:  { nombre: 'Club Atlético Los Ceibos', corto: 'Los Ceibos', sigla: 'CLC', c1: '#1638A8', c2: '#E4262C', camiseta: 'banda' },
  tolosa:  { nombre: 'Defensores de Tolosa', corto: 'Def. de Tolosa', sigla: 'DT', c1: '#FFD21A', c2: '#17130A', camiseta: 'aro' },
  dique:   { nombre: 'Unión del Dique', corto: 'Unión del Dique', sigla: 'UD', c1: '#FFFFFF', c2: '#6B2C91', camiseta: 'bastones' },
};
const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const hex = a => '#' + a.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
const mezcla = (a, b, t) => hex(rgb(a).map((v, i) => v * (1 - t) + rgb(b)[i] * t));
const lum = h => { const [r, g, b] = rgb(h).map(v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
const contraste = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
const sobre = c => contraste(c, '#FFFFFF') >= 4.5 ? '#FFFFFF' : contraste(c, '#17150F') >= 4.5 ? '#17150F' : '#000000';
// Oscurece un color hasta que se pueda leer sobre `fondo`.
const legible = (c, fondo, min) => { let t = 0; while (contraste(mezcla(c, '#000000', t), fondo) < min && t < 1) t += .02; return mezcla(c, '#000000', t); };
// Dos colores elegidos por el club -> todos los que usa la interfaz.
function tema(c1, c2) {
  const claro1 = lum(c1) > .8, base = claro1 ? c2 : c1;       // con blanco, el que tiñe es el segundo color
  const papel = mezcla('#FFFFFF', base, .09);
  // Un amarillo oscurecido da mostaza: si el otro color del club ya es oscuro, la tinta es ese.
  const tinta = !claro1 && contraste(base, papel) < 3 && contraste(c2, papel) >= 7 ? c2 : legible(base, papel, 7);
  const accion = contraste(c2, '#FFFFFF') >= 3 ? c2 : tinta;   // el botón de pagar siempre se despega del fondo
  return { c1, c2, on1: sobre(c1), on2: sobre(c2), base, onbase: sobre(base), papel, tinta,
    suave: mezcla('#FFFFFF', base, .2), profundo: mezcla(tinta, '#000000', .35), accion, onaccion: sobre(accion) };
}
const Q = new URLSearchParams(location.search);
let club = CLUBES[Q.get('club')] || CLUBES.ceibos;
if (/^[0-9a-f]{6}$/i.test(Q.get('c1') || '')) club = { ...club, c1: '#' + Q.get('c1'), c2: '#' + (Q.get('c2') || '222222') };
const T = tema(club.c1, club.c2);
for (const [k, v] of Object.entries(T)) document.documentElement.style.setProperty('--' + k, v);

const $ = n => '$\u00a0' + n.toLocaleString('es-AR');
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const FAMILIA = [
  { nombre: 'Thiago', apellido: 'Benítez', nro: '2114', disciplina: 'Fútbol', categoria: 'Infantil', anio: '2012', cuota: 23000, debe: ['noviembre', 'diciembre'] },
  { nombre: 'Martina', apellido: 'Benítez', nro: '1907', disciplina: 'Vóley', categoria: 'Mini', anio: '2015', cuota: 21000, debe: ['diciembre'] },
  { nombre: 'Diego', apellido: 'Benítez', nro: '1482', disciplina: 'Socio', categoria: 'Cuota social', anio: '', cuota: 12000, debe: [] },
];
const PAGOS = [
  { d: 5, m: 'dic', monto: 12000, que: 'Diciembre de Diego', medio: 'Efectivo' },
  { d: 8, m: 'nov', monto: 33000, que: 'Noviembre de Martina y Diego', medio: 'Transferencia' },
  { d: 9, m: 'oct', monto: 56000, que: 'Octubre de los tres', medio: 'Mercado Pago' },
];
// [categoría, socios, pagaron diciembre]
const DISCIPLINAS = [
  { n: 'Fútbol', cat: [['2010', 18, 13], ['2011', 20, 17], ['2012', 22, 13], ['2013', 24, 19], ['2014', 21, 16], ['Primera', 26, 15]] },
  { n: 'Vóley', cat: [['Mini', 16, 12], ['Sub 14', 18, 14], ['Primera', 14, 11]] },
  { n: 'Básquet', cat: [['Premini', 14, 9], ['U13', 16, 13]] },
  { n: 'Patín', cat: [['Escuela', 14, 11], ['Competición', 10, 9]] },
];
const suma = (d, i) => d.cat.reduce((a, c) => a + c[i], 0);
const MES = { emitido: 5107000, cobrado: 3758000, falta: 1349000, socios: 233, pagaron: 172, deben: 61 };
const DEUDORES = [
  ['Agustín', 'Farías', 4, 'Norma Farías', 'Avisado el 12/12'], ['Bautista', 'Ledesma', 3, 'Raúl Ledesma', 'Avisado el 12/12'],
  ['Thiago', 'Benítez', 2, 'Diego Benítez', 'Sin avisar'], ['Lautaro', 'Sosa', 2, 'Marcela Sosa', 'Sin avisar'],
  ['Joaquín', 'Paredes', 2, 'Iván Paredes', 'Sin teléfono'], ['Benjamín', 'Ojeda', 1, 'Lucía Ojeda', 'Sin avisar'],
  ['Valentino', 'Ruiz', 1, 'Pablo Ruiz', 'Sin avisar'], ['Santino', 'Acuña', 1, 'Carla Acuña', 'Prometió el 20/12'],
  ['Ciro', 'Maidana', 1, 'Hugo Maidana', 'Sin avisar'],
].map(([nombre, apellido, meses, tutor, aviso]) => ({ nombre, apellido, meses, tutor, aviso, monto: meses * 23000, cuales: MESES.slice(12 - meses) }));
const DEUDA_2012 = DEUDORES.reduce((a, d) => a + d.monto, 0);
const MOVS = [
  ['10:42', 'Familia Quiroga', 'Mercado Pago', 42000], ['11:15', 'Milagros Acosta', 'Efectivo', 19000], ['16:30', 'Familia Ibarra', 'Transferencia', 46000],
];
const ICO = {
  inicio: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z', pagos: 'M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2zM9 8h6M9 12h6', carnet: 'M3 5h18v14H3zM7 15c0-3 5-3 5 0M9.500 9.500a1 1 0 1 0 .01 0M15 10h3M15 14h3',
  socios: 'M9 11a3.500 3.500 0 1 0-.01 0M3 20c0-6 12-6 12 0M16 4.500a3.500 3.500 0 0 1 0 6.500M18 14.500c2 .8 3 2.500 3 5.500', cobrar: 'M3 7h18v11H3zM12 15a2.500 2.500 0 1 0-.01 0M6 10v0M18 15v0',
  cuotas: 'M4 5h16v16H4zM4 10h16M8 3v4M16 3v4', mas: 'M4 7h16M4 12h16M4 17h16', mensaje: 'M4 4h16v12H10l-5 4v-4H4z', flecha: 'M9 5l7 7-7 7', abajo: 'M5 9l7 7 7-7', buscar: 'M10.500 17a6.500 6.500 0 1 0-.01 0M15.500 15.500L21 21', tilde: 'M4 12l5.500 6L20 6', mas1: 'M12 4v16M4 12h16', qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM18 14h2M14 20v-1',
};
const ico = (n, s = 24) => `<svg class="ico" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${ICO[n]}"/></svg>`;
const qr = n => { const [s, d] = QRS[n]; return `<svg class="qr" viewBox="-2 -2 ${s + 4} ${s + 4}" role="img" aria-label="Código QR del socio ${n}" shape-rendering="crispEdges"><path fill="#fff" d="M-2-2h${s + 4}v${s + 4}h-${s + 4}z"/><path d="${d}" fill="#000"/></svg>`; };

function montar(PANTALLAS) {
  const id = PANTALLAS[Q.get('pantalla')] ? Q.get('pantalla') : 'socio';
  document.title = `MiClub, ${id}`;
  document.body.innerHTML = (Q.has('captura') ? '' : `<form class="demo" aria-label="Opciones del prototipo">
    <label>Pantalla <select name="pantalla">${Object.keys(PANTALLAS).map(k => `<option${k === id ? ' selected' : ''}>${k}</option>`).join('')}</select></label>
    <label>Club <select name="club">${Object.entries(CLUBES).map(([k, c]) => `<option value="${k}"${c.nombre === club.nombre ? ' selected' : ''}>${c.nombre}</option>`).join('')}</select></label></form>`)
    + `<div class="marco ${id === 'escritorio' ? 'ancho' : 'movil'} p-${id}">${PANTALLAS[id]()}</div>`;
  document.querySelector('.demo')?.addEventListener('change', e => e.currentTarget.requestSubmit());
  // Elegir a quién pagarle actualiza el total en el acto.
  const total = () => { const n = [...document.querySelectorAll('[data-monto]:checked')].reduce((a, i) => a + +i.dataset.monto, 0);
    document.querySelectorAll('[data-total]').forEach(e => e.textContent = $(n)); document.querySelectorAll('[data-pagar]').forEach(b => b.disabled = !n); };
  document.addEventListener('change', e => e.target.matches('[data-monto]') && total());
}
