import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkAudit } from './audit-prod.mjs';

const report = {
  vulnerabilities: {
    mysql2: { via: [{ severity: 'high', url: 'https://github.com/advisories/GHSA-aaaa' }] },
    prisma: { via: ['mysql2'] },
    other: { via: [{ severity: 'moderate', url: 'https://github.com/advisories/GHSA-mmmm' }] },
  },
};
const exception = { project: 'backend', package: 'mysql2', advisory: 'GHSA-aaaa', expires: '2027-03-31' };

test('falla sin excepción y pasa con ella', () => {
  assert.equal(checkAudit('backend', report, [], '2027-01-01').problems.length, 1);
  assert.equal(checkAudit('backend', report, [exception], '2027-01-01').problems.length, 0);
});

test('la excepción no vale vencida, ni en otro proyecto, ni para otro aviso', () => {
  assert.equal(checkAudit('backend', report, [exception], '2027-04-01').problems.length, 1);
  assert.equal(checkAudit('frontend', report, [exception], '2027-01-01').problems.length, 1);
  assert.equal(checkAudit('backend', report, [{ ...exception, advisory: 'GHSA-zzzz' }], '2027-01-01').problems.length, 1);
});

test('un informe que no llegó es una falla', () => {
  assert.equal(checkAudit('backend', { error: { summary: 'sin red' } }, [], '2027-01-01').problems.length, 1);
});
