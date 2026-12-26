// Datos inventados y reproducibles: la misma semilla da siempre el mismo club.
const HOY = { d: 18, m: 11 }, ANIO = 2026;
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const TEMPORADA = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; // marzo a diciembre
const r = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
// disciplina: [cuota, [categoría, años de nacimiento, peso, inclinación a deber]]
const DISCIPLINAS = [
  ['Fútbol', 23000, [['Escuelita 2020', [2020], 5], ['Escuelita 2019', [2019], 5], ['Infantil 2018', [2018], 5], ['Infantil 2017', [2017], 5], ['Infantil 2016', [2016], 5], ['Infantil 2015', [2015], 5], ['Infantil 2014', [2014], 5, 1.7], ['Infantil 2013', [2013], 5], ['Infantil 2012', [2012], 5], ['Novena 2011', [2011], 4], ['Octava 2010', [2010], 4], ['Séptima 2009', [2009], 4], ['Quinta 2008', [2008], 3], ['Primera', r(1994, 2007), 4, 1.5]]],
  ['Vóley', 21000, [['Mini', [2017, 2018], 4], ['Sub 12', [2015, 2016], 4], ['Sub 13', [2014], 3], ['Sub 14', [2013], 3], ['Sub 16', [2011, 2012], 4], ['Sub 18', [2009, 2010], 3], ['Primera', r(1995, 2008), 3], ['Maxi', r(1975, 1994), 3]]],
  ['Básquet', 21000, [['Escuelita', [2019, 2020], 3], ['Premini', [2017, 2018], 4], ['Mini', [2015, 2016], 4], ['U13', [2013, 2014], 4], ['U15', [2011, 2012], 4], ['U17', [2009, 2010], 3], ['U21', r(2005, 2008), 2], ['Primera', r(1992, 2004), 2]]],
  ['Hockey', 26000, [['Escuelita', [2018, 2019, 2020], 4], ['Décima', [2016, 2017], 4], ['Novena', [2014, 2015], 4], ['Octava', [2012, 2013], 4], ['Séptima', [2010, 2011], 4, 2.1], ['Quinta', [2008, 2009], 3], ['Primera', r(1990, 2007), 3]]],
  ['Patín', 19000, [['Escuela', r(2018, 2021), 4], ['Inicial', [2015, 2016, 2017], 4], ['Formativo', [2012, 2013, 2014], 3], ['Competición', r(2002, 2011), 2]]],
  ['Natación', 18000, [['Bebés', [2022, 2023, 2024], 3], ['Niños', r(2014, 2021), 7], ['Jóvenes', r(2007, 2013), 4], ['Adultos', r(1955, 2006), 6]]],
].map(([nombre, cuota, cats], i) => ({ i, nombre, cuota, cats }));
const CATS = DISCIPLINAS.flatMap(d => d.cats.map(([nombre, anios, peso, sesgo = 1]) => ({ d: d.i, nombre, anios, peso, sesgo })));
CATS.forEach((c, i) => c.i = i);
const APELLIDOS = 'Acosta Acuña Aguirre Almada Álvarez Arce Arias Avalos Ayala Barrios Benegas Blanco Bravo Bustos Cabrera Cáceres Campos Cardozo Carrizo Castillo Castro Correa Coronel Díaz Domínguez Duarte Escobar Farías Fernández Ferreyra Figueroa Flores Franco Frías Gallardo Garay Giménez Godoy Gómez González Guzmán Heredia Herrera Ibarra Juárez Ledesma Leiva López Lucero Luna Maidana Maldonado Mansilla Medina Méndez Miranda Molina Montenegro Morales Moreno Muñoz Navarro Núñez Ojeda Ortiz Páez Paredes Peralta Pereyra Pérez Ponce Quiroga Ramírez Ramos Ríos Rivero Rodríguez Rojas Roldán Romero Ruiz Salinas Sánchez Silva Sosa Soto Suárez Toledo Torres Valdez Vargas Vega Vera Villalba Zárate'.split(' ');
const CHICOS = 'Agustín Alma Bautista Benicio Benjamín Camila Catalina Ciro Delfina Emilia Emma Faustino Felipe Francesca Guadalupe Isabella Jazmín Joaquín Juana Julián Lautaro Lola Lorenzo Lucía Malena Mateo Mía Milagros Morena Nahuel Nicolás Olivia Pilar Ramiro Renata Santino Simón Sofía Tomás Uma Valentino Victoria Zoe'.split(' ');
const GRANDES = 'Adriana Alejandro Andrea Carlos Carolina Claudia Cristian Daniela Eduardo Fernando Gabriela Gustavo Hernán Iván Javier Karina Laura Leandro Lorena Marcela Mariana Martín Mónica Natalia Norma Pablo Patricia Raúl Romina Sandra Sebastián Silvina Vanesa Verónica Walter'.split(' ');
// Estados de un casillero: P pagó, D debe, A pagó una parte, B beca total, N no se cobra, X anulado, F todavía no se emitió
function casilleros(precio, meses, azar, parcial) {
  return MESES.map((_, m) => {
    if (!TEMPORADA.includes(m)) return { e: 'N', total: 0, debe: 0 };
    const total = Math.round(precio * (m < 7 ? .85 : 1) / 100) * 100; // aumento en agosto
    const debe = m > 11 - meses;
    if (debe && parcial && m === 12 - meses) { const p = Math.round(total * (.3 + azar() * .4) / 1000) * 1000; return { e: 'A', total, debe: total - p, dia: 4 + Math.floor(azar() * 12) }; }
    return debe ? { e: 'D', total, debe: total } : { e: 'P', total, debe: 0, dia: 1 + Math.floor(azar() ** 1.4 * (m === 11 ? 18 : 26)), medio: azar() < .55 ? 'Mercado Pago' : azar() < .6 ? 'Transferencia' : 'Efectivo' };
  });
}
function generar(N) {
  let s = 20261218; const azar = () => (s = (s * 48271) % 2147483647) / 2147483647, de = a => a[Math.floor(azar() * a.length)];
  const bolsa = CATS.flatMap(c => Array(c.peso).fill(c)), socios = [], familias = [];
  const inscribir = (c, o = {}) => ({ c: c.i, d: c.d, beca: o.beca || 0, hermano: o.hermano || 0, precio: DISCIPLINAS[c.d].cuota * (1 - (o.beca || 0) / 100) * (1 - (o.hermano || 0) / 100) });
  const alta = (fam, o) => { const x = { id: socios.length, fam, ...o }; socios.push(x); fam.socios.push(x); return x; };
  // La familia que recorre el prototipo: dos disciplinas, pago parcial, media beca y un cargo anulado.
  const cat = (d, n) => CATS.find(c => DISCIPLINAS[c.d].nombre === d && c.nombre === n);
  const b = { id: 0, apellido: 'Benítez', tutor: 'Diego', tel: '221 555-0148', aviso: null, socios: [] }; familias.push(b);
  const fijo = (c, o, meses, dia) => { const i = inscribir(c, o); i.cas = casilleros(i.precio, meses, () => .3); i.cas.forEach((k, m) => { if (k.dia) k.dia = [8, 9, 7, 10, 8, 5][(m + dia) % 6]; if (k.e === 'P') k.medio = m % 3 ? 'Mercado Pago' : 'Transferencia'; }); return i; };
  const thiago = alta(b, { nro: 2114, nombre: 'Thiago', anio: 2012, ins: [fijo(cat('Fútbol', 'Infantil 2012'), {}, 1, 0), fijo(cat('Básquet', 'U15'), {}, 2, 0)] });
  Object.assign(thiago.ins[1].cas[10], { e: 'A', debe: 11000, dia: 9 });
  const martina = alta(b, { nro: 1907, nombre: 'Martina', anio: 2015, ins: [fijo(cat('Vóley', 'Sub 12'), { beca: 50 }, 1, 1)] });
  Object.assign(martina.ins[0].cas[6], { e: 'X', dia: 3, motivo: 'Lesión, no entrenó en julio' });
  alta(b, { nro: 1482, nombre: 'Diego', anio: 1981, ins: [fijo(cat('Natación', 'Adultos'), {}, 0, 3)] });
  const RITMO = [[.58, 1], [.8, 2], [.9, 3], [.96, 4], [.985, 6], [1, 8]];
  while (socios.length < N) {
    const u = azar(), n = Math.min(N - socios.length, u < .52 ? 1 : u < .84 ? 2 : u < .97 ? 3 : 4);
    const fam = { id: familias.length, apellido: de(APELLIDOS), tutor: de(GRANDES), tel: azar() < .94 ? `221 555-${String(Math.floor(azar() * 9999)).padStart(4, '0')}` : '', aviso: null, socios: [] };
    const nom = new Set(), v = azar(), w = azar(); familias.push(fam);
    for (let k = 0; k < n; k++) {
      const c = de(bolsa), anio = de(c.anios); let nombre; do nombre = de(anio < 2007 ? GRANDES : CHICOS); while (nom.has(nombre)); nom.add(nombre);
      const beca = azar() < .04 ? (azar() < .5 ? 100 : 50) : 0, o = { beca, hermano: k ? 10 : 0 };
      const meses = beca === 100 || v > .28 * c.sesgo ? 0 : RITMO.find(x => w < x[0])[1];
      const ins = [inscribir(c, o)];
      if (azar() < .08) { const otra = CATS.filter(x => x.d !== c.d && x.anios.includes(anio)); if (otra.length) ins.push(inscribir(de(otra), o)); }
      const parcial = meses && azar() < .14;
      ins.forEach((i, j) => { i.cas = beca === 100 ? MESES.map((_, m) => ({ e: TEMPORADA.includes(m) ? 'B' : 'N', total: 0, debe: 0 })) : casilleros(i.precio, meses, azar, parcial && !j); });
      if (azar() < .02 && !beca) Object.assign(ins[0].cas[4], { e: 'X', dia: 6, motivo: 'Estaba cargada dos veces' });
      alta(fam, { nro: 1000 + ((socios.length * 7919) % 8999), nombre, anio, ins });
    }
    const a = azar(); if (v < .5) fam.aviso = a < .42 ? null : a < .8 ? { t: 'avisado', d: 11 + Math.floor(azar() * 5) } : { t: 'prometio', d: 13 + Math.floor(azar() * 12) };
  }
  familias.forEach(recalcular);
  return { socios, familias };
}
const llano = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const nombreCat = i => `${DISCIPLINAS[i.d].nombre} ${CATS[i.c].nombre}`;
// El saldo nunca se guarda a mano: sale de los casilleros cada vez que cambian.
function recalcular(fam) {
  fam.debe = 0; fam.meses = 0;
  for (const x of fam.socios) {
    x.debe = 0; const peor = Array(12).fill('N'); const orden = 'NXFBPAD';
    for (const i of x.ins) i.cas.forEach((k, m) => { x.debe += k.debe; if (orden.indexOf(k.e) > orden.indexOf(peor[m])) peor[m] = k.e; });
    x.tira = peor.slice(2).join(''); x.meses = peor.filter(e => e === 'D' || e === 'A').length;
    x.etiqueta = x.ins.map(nombreCat).join(' y '); x.busca = llano(`${x.nombre} ${fam.apellido} ${x.nombre} ${x.nro} ${fam.tutor} ${x.etiqueta}`);
    fam.debe += x.debe; fam.meses = Math.max(fam.meses, x.meses);
  }
}
