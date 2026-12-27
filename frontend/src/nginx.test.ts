import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * Encabezados de seguridad del contenedor web (`nginx.conf` es la plantilla que usa la imagen).
 * Lo que cambie acá hay que repetirlo en el ingress de Azure: ver `infra/README.md`.
 */
// Con `core.autocrlf` en Windows el archivo llega con CRLF.
const conf = readFileSync(new URL('../nginx.conf', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const header = (name: string) => new RegExp(`add_header\\s+${name}\\s+"([^"]*)"\\s+always;`).exec(conf)?.[1];
const directives = (csp: string) => new Map(csp.split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
  const [name, ...values] = d.split(/\s+/);
  return [name!, values] as const;
}));

test('la CSP deja todo en el propio origen y no permite scripts ni estilos en línea', () => {
  const csp = header('Content-Security-Policy');
  assert.ok(csp, 'falta Content-Security-Policy');
  const d = directives(csp);
  assert.deepEqual(d.get('default-src'), ["'self'"]);
  assert.deepEqual(d.get('script-src'), ["'self'"]);
  assert.deepEqual(d.get('frame-ancestors'), ["'none'"]);
  assert.deepEqual(d.get('base-uri'), ["'none'"]);
  assert.deepEqual(d.get('object-src'), ["'none'"]);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|\*|https?:/);
});

test('Sentry y los demás destinos entran solo por CSP_CONNECT_EXTRA, que se rellena al arrancar', () => {
  const connect = directives(header('Content-Security-Policy')!).get('connect-src');
  assert.deepEqual(connect, ["'self'", '${CSP_CONNECT_EXTRA}']);
});

test('nosniff, Referrer-Policy y anti-iframe en cualquier respuesta (también errores)', () => {
  assert.equal(header('X-Content-Type-Options'), 'nosniff');
  assert.equal(header('Referrer-Policy'), 'no-referrer');
  assert.equal(header('X-Frame-Options'), 'DENY');
});

test('ningún location pisa los encabezados del server, salvo /api/ (que deja pasar los de la API)', () => {
  const plain = conf.replace(/\$\{[A-Z_]+\}/g, 'VAR'); // las llaves de las variables no son bloques
  // La anidada de `/api/` hereda sus encabezados: no puede definir ninguno.
  const nested = /\n {4}location (~ [^\n]+) \{\n([\s\S]*?)\n {4}\}/.exec(plain);
  assert.ok(nested, 'falta la location de las rutas con clave');
  assert.doesNotMatch(nested[2]!, /add_header|proxy_set_header/);
  const blocks = [...plain.replace(nested[0], '').matchAll(/location\s+([^{]+?)\s*\{([^}]*)\}/g)];
  assert.deepEqual(blocks.map((b) => b[1]), ['/api/', '/']);
  for (const [, path, body] of blocks) {
    assert.equal(/add_header/.test(body!), path === '/api/', `add_header en location ${path}`);
  }
  assert.match(conf, /proxy_pass \$\{API_UPSTREAM_URL\};/);
});

test('las claves que viajan en la URL no van al log de accesos', () => {
  assert.match(conf, /access_log \S+ sin_claves;/);
  const format = /log_format sin_claves '([^']*)'/.exec(conf)?.[1] ?? '';
  assert.match(format, /\$log_uri/);
  assert.doesNotMatch(format, /\$request(_uri)?\b|\$uri|\$args|\$http_referer/);
  const map = /map \$request_uri \$log_uri \{([^}]*)\}/.exec(conf)?.[1] ?? '';
  for (const path of ['pago-simulado', 'api/v1/public/simulated-checkouts/', 'api/v1/public/pay/', 'pagar/']) {
    assert.ok(map.includes(`~^/${path}`), path);
  }
});

test('las rutas con clave no escriben la URL en el error log', () => {
  const nested = /location ~ (\S+) \{([^}]*error_log[\s\S]*?)\n {4}\}/.exec(conf);
  assert.ok(nested);
  const matches = new RegExp(nested[1]!);
  for (const path of ['/api/v1/public/pay/x', '/api/v1/public/simulated-checkouts/x', '/api/auth/reset-password/x']) {
    assert.match(path, matches);
  }
  assert.doesNotMatch('/api/v1/accounts', matches);
  assert.match(nested[2]!, /error_log \S+ crit;/);
});

function connectFor(dsn: string, extra = ''): string | null {
  const script = fileURLToPath(new URL('../csp-from-dsn.envsh', import.meta.url));
  const run = spawnSync('sh', ['-c', `. "$1"; printf %s "$CSP_CONNECT_EXTRA"`, 'sh', script], {
    env: { ...process.env, SENTRY_DSN: dsn, CSP_CONNECT_EXTRA: extra }, encoding: 'utf8',
  });
  return run.error ? null : run.stdout;
}

test('con un DSN de Sentry, la CSP le abre solo ese host', (t) => {
  const got = connectFor('https://abc123@o4510.ingest.us.sentry.io/456');
  if (got === null) return t.skip('no hay sh');
  assert.equal(got, 'https://o4510.ingest.us.sentry.io');
  assert.equal(connectFor('', ''), '');
  assert.equal(connectFor('https://a@evil.com;script-src */1'), '');
  assert.equal(connectFor('https://abc@o1.ingest.sentry.io/2', 'https://otro.example'), 'https://otro.example');
});
