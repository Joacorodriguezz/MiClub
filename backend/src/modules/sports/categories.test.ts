import { describe, expect, it } from 'vitest';
import { birthYearOf, defaultSeasonDates, deriveCategory, findOverlap, shiftEquivalences } from './categories';

const row = (id: string, name: string, from: number, to = from) => ({ id, name, birthYearFrom: from, birthYearTo: to });

describe('categoría deportiva derivada', () => {
  // La prenovena es la clase 2013 en una liga y la 2014 en la otra: mismo nombre, años distintos.
  const regional = [row('r1', 'Prenovena', 2013), row('r2', 'Novena', 2014, 2015)];
  const federacion = [row('f1', 'Prenovena', 2014), row('f2', 'Novena', 2015, 2016)];

  it('el mismo nombre corresponde a años distintos según la liga', () => {
    expect(deriveCategory(2013, regional)?.name).toBe('Prenovena');
    expect(deriveCategory(2013, federacion)).toBeNull();
    expect(deriveCategory(2014, federacion)?.name).toBe('Prenovena');
    expect(deriveCategory(2014, regional)?.name).toBe('Novena');
  });
  it('una excepción manual gana sobre la derivada', () => {
    expect(deriveCategory(2013, regional, regional[1])).toEqual({ name: 'Novena', equivalenceId: 'r2', isException: true });
  });
  it('detecta años que se pisan', () => {
    expect(findOverlap(regional)).toBeNull();
    expect(findOverlap([row('a', 'A', 2010, 2012), row('b', 'B', 2012, 2013)])?.map((r) => r.name)).toEqual(['A', 'B']);
  });
  it('cambio de temporada: corre la tabla un año y conserva los nombres', () => {
    expect(shiftEquivalences(regional, 1)).toEqual([
      { name: 'Prenovena', birthYearFrom: 2014, birthYearTo: 2014 },
      { name: 'Novena', birthYearFrom: 2015, birthYearTo: 2016 },
    ]);
  });
  it('año de nacimiento y temporada por defecto', () => {
    expect(birthYearOf('2013-12-31')).toBe(2013);
    expect(defaultSeasonDates(2027)).toEqual({ startsOn: '2027-03-01', endsOn: '2027-12-31' });
  });
});
