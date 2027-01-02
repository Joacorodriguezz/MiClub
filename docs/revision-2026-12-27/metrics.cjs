const fs = require("fs"),
  path = require("path"),
  ts = require(process.cwd() + "/node_modules/typescript");
const root = path.resolve("src/modules"),
  list = fs
    .readdirSync(root, { recursive: true })
    .filter((p) => p.endsWith(".ts") && !p.endsWith(".test.ts"))
    .map((p) => path.resolve(root, p));
const edges = {},
  graph = {},
  direct = [],
  http = [],
  infra = [],
  both = [],
  sizes = [];
for (const p of list) {
  const src = fs.readFileSync(p, "utf8"),
    m = path.relative(root, p).split(path.sep)[0];
  sizes.push([src.split("\n").length, path.basename(p)]);
  const imports = ts
    .createSourceFile(p, src, ts.ScriptTarget.Latest, true)
    .statements.filter(ts.isImportDeclaration);
  const imp = imports.map((i) => i.moduleSpecifier.text);
  if (p.endsWith(".service.ts")) {
    if (imp.some((i) => i.includes("http-error"))) http.push(p);
    if (imp.some((i) => i.includes("/infrastructure/"))) infra.push(p);
    if (
      imp.some((i) => i.includes("/infrastructure/")) &&
      imp.some((i) => i.includes("http-error"))
    )
      both.push(p);
  }
  if (p.endsWith(".routes.ts") && /\btx\.(\$|[a-zA-Z]+\.)/.test(src))
    direct.push(path.basename(p));
  for (const i of imports) {
    if (i.importClause?.isTypeOnly) continue;
    const dest = path.resolve(path.dirname(p), i.moduleSpecifier.text) + ".ts";
    if (!list.includes(dest)) continue;
    const n = path.relative(root, dest).split(path.sep)[0];
    (graph[p] ??= []).push(dest);
    if (n !== m) edges[m + ">" + n] = (edges[m + ">" + n] || 0) + 1;
  }
}
const cycles = new Set();
function visit(p, trace = []) {
  if (trace.includes(p)) {
    cycles.add(
      trace
        .slice(trace.indexOf(p))
        .map((x) => path.relative(root, x))
        .sort()
        .join(" / "),
    );
    return;
  }
  for (const n of graph[p] || []) visit(n, trace.concat(p));
}
list.forEach((p) => visit(p));
console.log(
  process.cwd().split(path.sep).at(-2),
  list.length,
  http.length,
  infra.length,
  both.length,
  direct.length,
  JSON.stringify(sizes.sort((a, b) => b[0] - a[0]).slice(0, 4)),
  JSON.stringify(
    Object.keys(edges).filter((k) => edges[k.split(">").reverse().join(">")]),
  ),
  JSON.stringify([...cycles].slice(0, 5)),
);
