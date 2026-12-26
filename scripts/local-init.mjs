#!/usr/bin/env node
// Genera el `.env` del docker compose local con valores ALEATORIOS (nada fijo en el repo).
//
//   npm run local:init              crea `.env` si no existe y muestra la contraseña de la demo
//   npm run local:init -- --force   regenera todo (después: `docker compose down -v`)
//
// Sin dependencias; anda igual en Windows, macOS y Linux. `.env` está en .gitignore.
import { randomBytes, randomInt } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, '.env');
const force = process.argv.includes('--force');

const token = (bytes) => randomBytes(bytes).toString('base64url');
// Sin caracteres que se confundan al leerla o al escribirla (0/O, 1/l/I) y sin símbolos que rompan una URL.
const ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const readable = (length) => Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

/** Lee un `.env` simple (CLAVE=valor). Lo usan este script y el e2e. */
export function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (match && !line.trim().startsWith('#')) out[match[1]] = match[2];
  }
  return out;
}

function main() {
  let values;
  if (existsSync(target) && !force) {
    values = parseEnv(readFileSync(target, 'utf8'));
    console.log(`Ya existe ${target}: no se toca (usá --force para regenerarlo).`);
  } else {
    values = {
      POSTGRES_PASSWORD: token(18),
      OWNER_PASSWORD: token(18),
      RUNTIME_PASSWORD: token(18),
      AUTH_PASSWORD: token(18),
      BETTER_AUTH_SECRET: token(48),
      APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      DEMO_PASSWORD: readable(16),
    };
    const header = [
      '# Generado por `npm run local:init`. NO se versiona (.gitignore). Solo para el compose local.',
      '# Puertos opcionales: DB_PORT, API_PORT, WEB_PORT, COMPOSE_PROJECT_NAME (ver .env.docker.example).',
    ];
    writeFileSync(target, [...header, ...Object.entries(values).map(([k, v]) => `${k}=${v}`), ''].join('\n'), { mode: 0o600 });
    console.log(`Creado ${target} con valores aleatorios.`);
    if (existsSync(join(root, 'docker-compose.yml'))) {
      console.log('Si ya habías levantado la base con otros valores: `docker compose down -v` antes de volver a levantar.');
    }
  }
  console.log('');
  console.log(`Contraseña de las cuentas de demostración: ${values.DEMO_PASSWORD ?? '(falta DEMO_PASSWORD en .env)'}`);
  console.log('Siguiente paso: docker compose up --build');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
