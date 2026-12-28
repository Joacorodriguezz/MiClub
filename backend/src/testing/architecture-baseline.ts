import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { measureDebt } from './architecture';

/** `npm run arch:baseline`: reescribe la línea base con lo que hay hoy en el código. */
const root = path.resolve(__dirname, '../..');
const debt = measureDebt(path.join(root, 'src'));
writeFileSync(path.join(root, 'architecture-baseline.json'), `${JSON.stringify(debt, null, 2)}\n`);
console.log(
  `services → infrastructure: ${debt.servicesImportingInfrastructure.length}\n` +
    `services → http-error: ${debt.servicesImportingHttpError.length}\n` +
    `rutas con tx: ${Object.keys(debt.routesWithDirectTx).length}\n` +
    `módulos en ambos sentidos: ${debt.mutualModuleDependencies.length}`,
);
