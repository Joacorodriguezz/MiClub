import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

/**
 * Deuda de arquitectura contada sobre el código (no entra en el build). La compara con
 * `architecture-baseline.json` la prueba `src/architecture.test.ts`.
 *
 * Se cuenta **por módulo**, no por archivo: renombrar o partir archivos no cambia el resultado mientras no haya
 * más archivos acoplados ni más consultas. Se mira todo archivo del módulo, se llame como se llame.
 */
export interface ArchitectureDebt {
  /** Archivos (salvo `*.routes.ts`) que importan `infrastructure/`. */
  filesImportingInfrastructure: Record<string, number>;
  /** Archivos (salvo `*.routes.ts`) que importan `shared/errors/http-error`. */
  filesImportingHttpError: Record<string, number>;
  /** Cuántos `tx.algo` hay en las `*.routes.ts`: las rutas que consultan la base ellas mismas. */
  directTxInRoutes: Record<string, number>;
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

const add = (counts: Record<string, number>, module: string, n = 1) => {
  if (n > 0) counts[module] = (counts[module] ?? 0) + n;
};

export function measureDebt(srcDir: string): ArchitectureDebt {
  const infrastructure: Record<string, number> = {};
  const httpError: Record<string, number> = {};
  const routes: Record<string, number> = {};
  const edges = new Set<string>();

  // Ordenados: así las claves del archivo salen siempre en el mismo orden.
  for (const file of sources(srcDir).filter((f) => f.startsWith('modules/')).sort()) {
    const parsed = ts.createSourceFile(file, readFileSync(path.join(srcDir, file), 'utf8'), ts.ScriptTarget.Latest, true);
    const { imports, txAccesses } = inspect(parsed);
    const targets = imports.filter((s) => s.startsWith('.')).map((s) => path.posix.join(path.posix.dirname(file), s));
    const from = file.split('/')[1]!;
    if (file.endsWith('.routes.ts')) {
      add(routes, from, txAccesses);
    } else {
      if (targets.some((t) => t.startsWith('infrastructure/'))) add(infrastructure, from);
      if (targets.includes('shared/errors/http-error')) add(httpError, from);
    }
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
    filesImportingInfrastructure: infrastructure,
    filesImportingHttpError: httpError,
    directTxInRoutes: routes,
    mutualModuleDependencies: mutual,
  };
}

/** `worse`: deuda que no estaba en la base. `better`: deuda de la base que ya no está. */
export function compareDebt(baseline: ArchitectureDebt, current: ArchitectureDebt): { worse: string[]; better: string[] } {
  const worse: string[] = [];
  const better: string[] = [];
  for (const key of ['filesImportingInfrastructure', 'filesImportingHttpError', 'directTxInRoutes'] as const) {
    for (const module of [...new Set([...Object.keys(baseline[key]), ...Object.keys(current[key])])].sort()) {
      const before = baseline[key][module] ?? 0;
      const now = current[key][module] ?? 0;
      const line = `${key}: ${module} (${before} → ${now})`;
      if (now > before) worse.push(line);
      if (now < before) better.push(line);
    }
  }
  for (const pair of current.mutualModuleDependencies) if (!baseline.mutualModuleDependencies.includes(pair)) worse.push(`mutualModuleDependencies: ${pair}`);
  for (const pair of baseline.mutualModuleDependencies) if (!current.mutualModuleDependencies.includes(pair)) better.push(`mutualModuleDependencies: ${pair}`);
  return { worse, better };
}
