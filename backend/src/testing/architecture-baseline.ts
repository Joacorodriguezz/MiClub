import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { measureDebt } from './architecture';

/** `npm run arch:baseline`: reescribe la línea base con lo que hay hoy en el código. */
const root = path.resolve(__dirname, '../..');
const debt = measureDebt(path.join(root, 'src'));
writeFileSync(path.join(root, 'architecture-baseline.json'), `${JSON.stringify(debt, null, 2)}\n`);
const total = (counts: Record<string, number>) => Object.values(counts).reduce((sum, n) => sum + n, 0);
console.log(
  `archivos → infrastructure: ${total(debt.filesImportingInfrastructure)}\n` +
    `archivos → http-error: ${total(debt.filesImportingHttpError)}\n` +
    `accesos tx en rutas: ${total(debt.directTxInRoutes)}\n` +
    `módulos en ambos sentidos: ${debt.mutualModuleDependencies.length}`,
);
