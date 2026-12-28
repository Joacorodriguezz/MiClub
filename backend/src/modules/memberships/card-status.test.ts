import { describe, expect, it } from 'vitest';
import { accountHolder } from './card-status';

const p = (id: string, birth?: string) => ({ id, birthDate: birth ? new Date(`${birth}T00:00:00.000Z`) : null });
const TODAY = '2026-12-27';

describe('a quién se le atribuye lo que es de la cuenta', () => {
  it('al adulto de más edad', () => {
    expect(accountHolder([p('hijo', '2015-03-01'), p('madre', '1985-05-05'), p('padre', '1982-01-01')], TODAY)).toBe('padre');
  });
  it('primero a quien figura como titular, salvo que sea menor', () => {
    const titular = (person: ReturnType<typeof p>) => ({ ...person, titular: true });
    expect(accountHolder([titular(p('madre', '1985-05-05')), p('padre', '1982-01-01')], TODAY)).toBe('madre');
    expect(accountHolder([titular(p('madre')), p('hijo', '2015-03-01')], TODAY)).toBe('madre');
    expect(accountHolder([titular(p('madre')), titular(p('padre'))], TODAY)).toBeNull();
    expect(accountHolder([titular(p('hijo', '2015-03-01')), p('padre', '1982-01-01')], TODAY)).toBe('padre');
    expect(accountHolder([titular(p('hijo', '2015-03-01')), p('sin-fecha')], TODAY)).toBeNull();
  });
  it('cumplir 18 hoy ya cuenta; mañana, todavía no', () => {
    expect(accountHolder([p('a', '2008-12-27')], TODAY)).toBe('a');
    expect(accountHolder([p('a', '2008-12-28')], TODAY)).toBeNull();
  });
  it('sin adultos conocidos, a nadie, salvo quien está solo y sin fecha', () => {
    expect(accountHolder([p('hijo', '2015-03-01'), p('sin-fecha')], TODAY)).toBeNull();
    expect(accountHolder([p('a'), p('b')], TODAY)).toBeNull();
    expect(accountHolder([p('solo')], TODAY)).toBe('solo');
    expect(accountHolder([], TODAY)).toBeNull();
  });
});
