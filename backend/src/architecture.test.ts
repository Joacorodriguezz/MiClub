import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ESLint } from 'eslint';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ArchitectureDebt, compareDebt, measureDebt } from './testing/architecture';

const root = path.resolve(__dirname, '..');
const baseline = JSON.parse(readFileSync(path.join(root, 'architecture-baseline.json'), 'utf8')) as ArchitectureDebt;

describe('deuda de arquitectura contra la línea base', () => {
  const { worse, better } = compareDebt(baseline, measureDebt(path.join(root, 'src')));

  it('no crece', () => {
    expect(
      worse,
      'Deuda nueva. Sacala (los servicios no conocen infraestructura ni HTTP, las rutas no consultan la base, ' +
        'los módulos no se importan en los dos sentidos). Si es inevitable, `npm run arch:baseline` y explicalo en el PR.',
    ).toEqual([]);
  });

  it('si bajó, la línea base se actualiza', () => {
    expect(better, 'La deuda bajó: corré `npm run arch:baseline` y commiteá architecture-baseline.json.').toEqual([]);
  });
});

describe('el conteo detecta deuda nueva', () => {
  let src: string;
  const write = (file: string, code: string) => {
    mkdirSync(path.dirname(path.join(src, file)), { recursive: true });
    writeFileSync(path.join(src, file), code);
  };
  beforeAll(() => {
    src = mkdtempSync(path.join(tmpdir(), 'miclub-arch-'));
  });
  afterAll(() => rmSync(src, { recursive: true, force: true }));

  it('renombrar o mover consultas dentro de un módulo no cambia el conteo; un archivo acoplado más, sí', () => {
    const coupled = "import type { T } from '../../infrastructure/database/tenant';\n";
    write('modules/c/c.service.ts', coupled);
    const before = measureDebt(src);
    rmSync(path.join(src, 'modules/c/c.service.ts'));
    write('modules/c/checkout.ts', coupled);
    expect(measureDebt(src)).toEqual(before);
    write('modules/c/access-token.ts', coupled);
    expect(compareDebt(before, measureDebt(src)).worse).toEqual(['filesImportingInfrastructure: c (1 → 2)']);
    rmSync(path.join(src, 'modules/c'), { recursive: true });
  });

  it('falla con cada tipo de deuda y avisa cuando baja', () => {
    write('modules/a/a.service.ts', 'export const a = 1;\r\n');
    write('modules/a/a.routes.ts', 'export const r = (tx: any) => tx.user.findMany();\r\n');
    write('modules/b/b.ts', "import { a } from '../a/a.service';\nexport const b = a;\n");
    const before = measureDebt(src);
    expect(before).toEqual({
      filesImportingInfrastructure: {},
      filesImportingHttpError: {},
      directTxInRoutes: { a: 1 },
      mutualModuleDependencies: [],
    });

    write(
      'modules/a/a.service.ts',
      "import type { T } from '../../infrastructure/database/tenant';\n" +
        "export { HttpError } from '../../shared/errors/http-error';\n" +
        "export const a = () => import('../b/b');\n",
    );
    write('modules/a/a.routes.ts', 'export const r = (tx: any) => [tx.user.findMany(), tx.$queryRaw`SELECT 1`];\n');
    const after = measureDebt(src);

    expect(compareDebt(before, after).worse).toEqual([
      'filesImportingInfrastructure: a (0 → 1)',
      'filesImportingHttpError: a (0 → 1)',
      'directTxInRoutes: a (1 → 2)',
      'mutualModuleDependencies: a <-> b',
    ]);
    expect(compareDebt(after, before)).toEqual({ worse: [], better: expect.arrayContaining(['mutualModuleDependencies: a <-> b']) });
  });
});

describe('límites de ESLint', () => {
  const eslint = new ESLint({ cwd: root });
  const rules = async (filePath: string, code: string) => {
    const [result] = await eslint.lintText(code, { filePath: path.join(root, filePath) });
    return result!.messages.map((m) => m.ruleId).filter((id) => id?.startsWith('no-restricted'));
  };

  it('`shared` e `infrastructure` no importan módulos ni el armado de rutas', async () => {
    for (const file of ['src/shared/utils/x.ts', 'src/infrastructure/database/x.ts']) {
      expect(await rules(file, "export { a } from '../../modules/auth/errors';\n")).toEqual(['no-restricted-imports']);
      expect(await rules(file, "export const a = () => import('../../modules/auth/errors');\n")).toEqual(['no-restricted-syntax']);
      expect(await rules(file, "export { tenantRoute } from '../../http/tenant-route';\n")).toEqual(['no-restricted-imports']);
    }
  }, 60_000);

  it('las reglas puras no importan Prisma, Express, infraestructura ni http-error', async () => {
    for (const spec of ['@prisma/client', 'express', '../../../infrastructure/database/tenant', '../../../shared/errors/http-error', '../../../shared/http/tenant-context']) {
      expect(await rules('src/modules/finance/domain/x.ts', `export * from '${spec}';\n`), spec).toContain('no-restricted-imports');
    }
    expect(await rules('src/modules/finance/allocation.ts', "export * from '@prisma/client';\n")).toEqual(['no-restricted-imports']);
    expect(await rules('src/modules/finance/domain/x.ts', "export * from '../../../shared/utils/money';\n")).toEqual([]);
  }, 60_000);

  it('cada archivo de la lista de reglas puras existe', async () => {
    const config = (await import(pathToFileURL(path.join(root, 'eslint.config.mjs')).href)) as { PURE_RULE_FILES: string[] };
    for (const file of config.PURE_RULE_FILES.filter((f) => !f.includes('*'))) {
      expect(existsSync(path.join(root, file)), file).toBe(true);
    }
  });
});
