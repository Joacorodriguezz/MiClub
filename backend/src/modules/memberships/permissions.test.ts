import { describe, expect, it } from 'vitest';
import { isPermission, PERMISSION_KEYS, PERMISSION_TEMPLATES, PERMISSIONS, withRequirements } from './permissions';

describe('catálogo de permisos', () => {
  it('es corto y cada permiso tiene nombre y descripción en español', () => {
    expect(PERMISSIONS.map((p) => p.key)).toEqual([...PERMISSION_KEYS]);
    expect(new Set(PERMISSION_KEYS).size).toBe(PERMISSION_KEYS.length);
    expect(PERMISSION_KEYS.length).toBeLessThanOrEqual(16);
    for (const p of PERMISSIONS) {
      expect(p.label.length).toBeGreaterThan(3);
      expect(p.description).toMatch(/\.$/);
      p.requires.forEach((r) => expect(isPermission(r)).toBe(true));
    }
  });

  it('las plantillas solo usan permisos del catálogo y ya traen lo que necesitan', () => {
    for (const t of PERMISSION_TEMPLATES) {
      t.permissions.forEach((p) => expect(isPermission(p)).toBe(true));
      expect(withRequirements(t.permissions)).toEqual([...t.permissions].sort());
    }
    expect(PERMISSION_TEMPLATES.map((t) => t.label)).toEqual(['Tesorero', 'Cobrador', 'Secretaría', 'Director técnico', 'Nutricionista']);
  });

  it('tildar un permiso trae lo que hace falta para usarlo', () => {
    expect(withRequirements(['payments.record'])).toEqual(['finance.view', 'members.view', 'payments.record']);
    expect(withRequirements([])).toEqual([]);
    expect(withRequirements(['club.settings', 'club.settings'])).toEqual(['club.settings']);
  });

  it('rechaza lo que no es una clave del catálogo', () => {
    expect(isPermission('payments.void')).toBe(true);
    expect(isPermission('admin')).toBe(false);
    expect(isPermission(undefined)).toBe(false);
  });
});
