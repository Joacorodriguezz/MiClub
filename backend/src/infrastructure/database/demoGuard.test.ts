import { describe, expect, it } from 'vitest';
import { DEMO_SEED_CLUBS, foreignClubs } from './demoGuard';

const { alerces } = DEMO_SEED_CLUBS;
const member = (organizationId: string, name: string, ownerEmail: string, role = 'OWNER') => ({ organizationId, name, ownerEmail, role });

describe('clubes ajenos a la demo', () => {
  it('acepta los del seed, con todo su equipo', () => {
    expect(foreignClubs([
      member('1', alerces.name, alerces.owner),
      member('1', alerces.name, 'tesoreria.alerces@demo.miclub.test', 'ADMIN'),
    ])).toEqual([]);
  });

  it('marca como ajeno un club con otro nombre, otro dueño o el mismo nombre sin la cuenta de demo', () => {
    expect(foreignClubs([member('1', 'Club Real', alerces.owner)])).toEqual(['1']);
    expect(foreignClubs([member('2', alerces.name, 'alguien@club.com.ar')])).toEqual(['2']);
    expect(foreignClubs([member('3', alerces.name, alerces.owner, 'ADMIN')])).toEqual(['3']);
  });
});
