import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

/**
 * Deuda de arquitectura contada sobre el código (no entra en el build). La compara con
 * `architecture-baseline.json` la prueba `src/architecture.test.ts`. Las rutas son siempre relativas
 * a `src/` y con `/`, para que dé lo mismo en Windows y en Linux.
 */
export interface ArchitectureDebt {
  /** `*.service.ts` que importan `infrastructure/`. */
  servicesImportingInfrastructure: string[];
  /** `*.service.ts` que importan `shared/errors/http-error`. */
  servicesImportingHttpError: string[];
  /** `*.routes.ts` que consultan la base ellas mismas: cuántos `tx.algo` tiene cada una. */
  routesWithDirectTx: Record<string, number>;
  /** Pares de módulos que se importan en los dos sentidos. */
  mutualModuleDependencies: string[];
}

function sources(dir: string, prefix = ''): string[] {
  return readdirSync(path.join(dir, prefix), { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return sources(dir, relative);
    return relative.endsWith('.ts') && !relative.endsWith('.test.ts') ? [relative] : [];
  });
}

/** Lo que importa un archivo (incluye tipos, reexportaciones, `import()` y `require`) y sus accesos `tx.`. */
function inspect(file: ts.SourceFile): { imports: string[]; txAccesses: number } {
  const imports: string[] = [];
  let txAccesses = 0;
  const add = (node: ts.Node | undefined) => {
    if (node && ts.isStringLiteralLike(node)) imports.push(node.text);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) add(node.argument.literal);
    else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require')) add(node.arguments[0]);
    } else if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && ts.isIdentifier(node.expression) && node.expression.text === 'tx') {
      txAccesses++;
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { imports, txAccesses };
}

export function measureDebt(srcDir: string): ArchitectureDebt {
  const infrastructure: string[] = [];
  const httpError: string[] = [];
  const routes: Record<string, number> = {};
  const edges = new Set<string>();

  for (const file of sources(srcDir).filter((f) => f.startsWith('modules/')).sort()) {
    const parsed = ts.createSourceFile(file, readFileSync(path.join(srcDir, file), 'utf8'), ts.ScriptTarget.Latest, true);
    const { imports, txAccesses } = inspect(parsed);
    const targets = imports.filter((s) => s.startsWith('.')).map((s) => path.posix.join(path.posix.dirname(file), s));
    if (file.endsWith('.service.ts')) {
      if (targets.some((t) => t.startsWith('infrastructure/'))) infrastructure.push(file);
      if (targets.includes('shared/errors/http-error')) httpError.push(file);
    }
    if (file.endsWith('.routes.ts') && txAccesses > 0) routes[file] = txAccesses;
    const from = file.split('/')[1]!;
    for (const target of targets) {
      const [root, to] = target.split('/');
      if (root === 'modules' && to && to !== from) edges.add(`${from} ${to}`);
    }
  }

  const mutual = [...edges]
    .map((edge) => edge.split(' ') as [string, string])
    .filter(([a, b]) => a < b && edges.has(`${b} ${a}`))
    .map(([a, b]) => `${a} <-> ${b}`)
    .sort();

  return {
    servicesImportingInfrastructure: infrastructure,
    servicesImportingHttpError: httpError,
    routesWithDirectTx: routes,
    mutualModuleDependencies: mutual,
  };
}

/** `worse`: deuda que no estaba en la base. `better`: deuda de la base que ya no está. */
export function compareDebt(baseline: ArchitectureDebt, current: ArchitectureDebt): { worse: string[]; better: string[] } {
  const worse: string[] = [];
  const better: string[] = [];
  for (const key of ['servicesImportingInfrastructure', 'servicesImportingHttpError', 'mutualModuleDependencies'] as const) {
    for (const item of current[key]) if (!baseline[key].includes(item)) worse.push(`${key}: ${item}`);
    for (const item of baseline[key]) if (!current[key].includes(item)) better.push(`${key}: ${item}`);
  }
  const files = new Set([...Object.keys(baseline.routesWithDirectTx), ...Object.keys(current.routesWithDirectTx)]);
  for (const file of [...files].sort()) {
    const before = baseline.routesWithDirectTx[file] ?? 0;
    const now = current.routesWithDirectTx[file] ?? 0;
    if (now > before) worse.push(`routesWithDirectTx: ${file} (${before} → ${now})`);
    if (now < before) better.push(`routesWithDirectTx: ${file} (${before} → ${now})`);
  }
  return { worse, better };
}
