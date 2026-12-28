import { describe, expect, it } from 'vitest';
import { parseCsv, readSpreadsheet } from './file';
import { applyPlan, correctionKey, buildSample, parseSheetDate, planProblem, rulesPlan } from './plan';

const TODAY = '2026-12-24';
const csv = `Club Ejemplo;;;;;
Apellido y Nombre;DNI;Cat.;Tel/Cel;Mail;F. Nac.
PÉREZ, ANA;30.111.222;Activo;221 555-1234;ana@test.local;25/03/1985
PEREZ JUAN CRUZ;no tiene;ACTIVO;(0221) 555-1234;;1/2/2015
De la Cruz María;31222333;Vitalicio;;no-es-mail;31/02/1950

Apellido y Nombre;DNI;Cat.;Tel/Cel;Mail;F. Nac.
Gómez, Luis;30111222;Activo;;;
Total socios;4;;;;`;

describe('importador de padrón', () => {
  const sheets = [{ name: 'CSV', rows: parseCsv(csv) }];

  it('lee CSV con comillas, separadores y latin1', async () => {
    expect(parseCsv('a,"b, ""c""",d\r\n1,2,3')).toEqual([['a', 'b, "c"', 'd'], ['1', '2', '3']]);
    const [sheet] = await readSpreadsheet(Buffer.from('Apellido;Nombre\nMuñoz;José', 'latin1'));
    expect(sheet?.rows[1]).toEqual(['Muñoz', 'José']);
    await expect(readSpreadsheet(Buffer.from('PKbasura'))).rejects.toMatchObject({ status: 400 });
  });

  it('las reglas encuentran los encabezados sin ayuda', () => {
    const plan = rulesPlan(sheets);
    expect(plan.headerRow).toBe(1);
    expect(plan.columns.map((c) => c.field)).toEqual(['fullName', 'dni', 'category', 'phone', 'email', 'birthDate']);
    expect(planProblem(plan, sheets)).toBeNull();
  });

  it('aplica el plan: normaliza, agrupa familias, descarta con motivo y avisa', () => {
    const preview = applyPlan(sheets, rulesPlan(sheets), new Set(), TODAY);
    expect(preview.people.map((p) => [p.lastName, p.firstName, p.dni, p.birthDate, p.category])).toEqual([
      ['De la Cruz', 'María', '31222333', null, 'Vitalicio'],
    ]);
    // Sin DNI o con un DNI que comparten dos personas: no entran hasta que se corrijan.
    expect(preview.pending.map((p) => [p.row, p.firstName, p.reason])).toEqual([
      [2, 'Ana', 'DNI repetido en el archivo en personas distintas'],
      [3, 'Juan Cruz', 'El DNI no es válido'],
      [7, 'Luis', 'DNI repetido en el archivo en personas distintas'],
    ]);
    expect(preview.discarded.map((d) => d.reason)).toEqual(['Encabezado repetido', 'Fila de totales']);
    expect(preview.people[0]?.warnings).toEqual(['Email no válido', 'Fecha de nacimiento no válida']);

    const plan = rulesPlan(sheets);
    const fixed = applyPlan(sheets, plan, new Set(), TODAY, {
      [correctionKey(plan, 3)]: '45.111.222', [correctionKey(plan, 7)]: '46111222',
    });
    expect(fixed.people.map((p) => [p.firstName, p.dni])).toEqual([
      ['Ana', '30111222'], ['Juan Cruz', '45111222'], ['María', '31222333'], ['Luis', '46111222'],
    ]);
    expect(fixed.pending).toEqual([]);
    expect(fixed.groups[0]).toMatchObject({ name: 'Familia Pérez', rows: [2, 3], reason: 'Mismo apellido y mismo teléfono' });
  });

  it('no repite socios que ya están en el club', () => {
    const preview = applyPlan(sheets, rulesPlan(sheets), new Set(['31222333']), TODAY);
    expect(preview.pending.map((p) => p.reason)).toContain('Ya hay un socio con ese DNI en el club');
  });

  it('interpreta años de dos dígitos y rechaza fechas futuras o imposibles', () => {
    expect(parseSheetDate('5/6/85', 'DMY', TODAY)).toBe('1985-06-05');
    expect(parseSheetDate('5/6/12', 'DMY', TODAY)).toBe('2012-06-05');
    expect(parseSheetDate('2030-01-01', 'DMY', TODAY)).toBeNull();
    expect(parseSheetDate('30/02/2000', 'DMY', TODAY)).toBeNull();
  });

  it('la muestra no lleva documentos, teléfonos, fechas ni emails', () => {
    const sample = JSON.stringify(buildSample(sheets));
    for (const secret of ['30.111.222', '31222333', '555-1234', 'ana@test.local', '25/03/1985']) expect(sample).not.toContain(secret);
    expect(sample).toContain('99.999.999');
  });

  it('la muestra tiene tamaño fijo', () => {
    const big = [{ name: 'x', rows: Array.from({ length: 5000 }, (_, i) => [`Socio ${i}`]) }];
    expect(buildSample(big)[0]?.rows.length).toBeLessThanOrEqual(31);
  });

  it('rechaza un plan que no corresponde al archivo', () => {
    const plan = rulesPlan(sheets);
    expect(planProblem({ ...plan, sheet: 3 }, sheets)).toMatch(/hoja/);
    expect(planProblem({ ...plan, columns: [] }, sheets)).toMatch(/nombre/);
  });

  it('reconoce "Nro Doc" como DNI y no confunde otras columnas numéricas', () => {
    const rows = [['Nº', 'Apellido', 'Nombre', 'Nro Doc', 'Dato'], ['1', 'Luna', 'Leandro', '90111011', '7']];
    const plan = rulesPlan([{ name: 'S', rows }]);
    expect(plan.columns.map((c) => c.field)).toEqual(['ignore', 'lastName', 'firstName', 'dni', 'ignore']);
  });

  it('una celda suelta con una nota no se importa como socio, pero una persona sin más datos sí', () => {
    const rows = [['Apellido', 'Nombre', 'DNI'], ['Luna', 'Leandro', '90111011'], ['Observaciones: revisar bajas de marzo', '', ''], ['Maidana', '', '90111012'], ['Maidana', '', '90.111.012']];
    const sheets = [{ name: 'S', rows }];
    const preview = applyPlan(sheets, rulesPlan(sheets), new Set(), TODAY);
    expect(preview.people.map((p) => p.lastName)).toEqual(['Luna', 'Maidana']);
    // La misma persona dos veces entra una sola.
    expect(preview.discarded).toMatchObject([{ row: 2, reason: 'Parece una nota, no un socio' }, { row: 4, reason: 'Fila repetida' }]);
  });
});

describe('correcciones de DNI por hoja y mapeo', () => {
  const sheet = (name: string, ...rows: string[][]) => ({ name, rows: [['Apellido', 'Nombre', 'DNI', 'Otro doc'], ...rows] });
  const sheets = [sheet('A', ['Perez', 'Ana', '', '31222333']), sheet('B', ['Gomez', 'Luis', '', ''])];
  const plan = rulesPlan(sheets);
  const corrections = { [correctionKey(plan, 1)]: '30111222' };
  const dnis = (p: typeof plan) => applyPlan(sheets, p, new Set(), TODAY, corrections).people.map((x) => [x.firstName, x.dni]);

  it('no pasa a la misma fila de otra hoja y vuelve al volver', () => {
    expect(dnis(plan)).toEqual([['Ana', '30111222']]);
    expect(dnis({ ...plan, sheet: 1 })).toEqual([]);
    expect(dnis(plan)).toEqual([['Ana', '30111222']]);
  });

  it('se deja de usar si cambia la columna del DNI', () => {
    const columns = plan.columns.map((c) => ({ ...c, field: c.index === 3 ? 'dni' as const : c.field === 'dni' ? 'ignore' as const : c.field }));
    expect(dnis({ ...plan, columns })).toEqual([['Ana', '31222333']]);
  });
});
