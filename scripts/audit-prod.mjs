#!/usr/bin/env node
// `npm audit` de las dependencias de producción: falla ante avisos altos o críticos que no estén
// exceptuados en .github/audit-exceptions.json (por proyecto, paquete y aviso, con vencimiento).
//
//   node scripts/audit-prod.mjs backend frontend
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SEVERE = new Set(['high', 'critical']);

/** Devuelve los problemas y las excepciones usadas. Pura, para poder probarla. */
export function checkAudit(project, report, exceptions, today) {
  if (!report?.vulnerabilities) {
    return { problems: [`${project}: npm audit no devolvió un informe (${report?.error?.summary ?? 'respuesta inesperada'})`], used: [] };
  }
  const problems = [];
  const used = [];
  for (const [name, vulnerability] of Object.entries(report.vulnerabilities)) {
    // Los `via` de texto son herencia de otro paquete: el aviso se evalúa donde nace.
    for (const advisory of vulnerability.via.filter((v) => typeof v === 'object' && SEVERE.has(v.severity))) {
      const id = advisory.url.split('/').pop();
      const exception = exceptions.find((e) => e.project === project && e.package === name && e.advisory === id);
      if (!exception) problems.push(`${project}: ${name} (${advisory.severity}) ${advisory.url}`);
      else if (exception.expires < today) problems.push(`${project}: venció el ${exception.expires} la excepción de ${name} ${id}`);
      else used.push(exception);
    }
  }
  return { problems, used };
}

function audit(directory) {
  try {
    return JSON.parse(execSync('npm audit --omit=dev --json', { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  } catch (error) {
    // npm sale con código 1 cuando hay avisos: el informe igual viene en la salida.
    try {
      return JSON.parse(error.stdout);
    } catch {
      return { error: { summary: 'npm audit falló sin informe' } };
    }
  }
}

function main(projects) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const { exceptions } = JSON.parse(readFileSync(join(root, '.github', 'audit-exceptions.json'), 'utf8'));
  const today = new Date().toISOString().slice(0, 10);
  let failed = false;
  for (const project of projects) {
    const { problems, used } = checkAudit(project, audit(join(root, project)), exceptions, today);
    for (const e of used) console.log(`${project}: exceptuado ${e.package} ${e.advisory} hasta ${e.expires}`);
    for (const e of exceptions.filter((x) => x.project === project && !used.includes(x))) {
      console.log(`${project}: la excepción ${e.package} ${e.advisory} ya no se usa: se puede borrar`);
    }
    for (const problem of problems) console.error(problem);
    if (problems.length) failed = true;
    else console.log(`${project}: sin avisos altos o críticos fuera de las excepciones`);
  }
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const projects = process.argv.slice(2);
  main(projects.length ? projects : ['backend', 'frontend']);
}
