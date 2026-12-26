import type { CorsOptions } from 'cors';

/** La identidad entrega el token de sesión en esta cabecera: el navegador solo la lee si se expone. */
const EXPOSED_HEADERS = ['set-auth-token'];

/**
 * En producción, CORS_ORIGIN debe estar definido en la configuración del ambiente.
 * Sin esto, la API no debe arrancar sirviendo solo a localhost.
 */
export function validateProductionEnv(): string | null {
  if (process.env.NODE_ENV === 'production' && !process.env.CORS_ORIGIN?.trim()) {
    return 'CORS_ORIGIN es obligatorio cuando NODE_ENV=production.';
  }
  return null;
}

function parseAllowedOrigins(raw: string): string[] {
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function parseOriginPattern(): RegExp | null {
  const patternRaw = process.env.CORS_ORIGIN_PATTERN?.trim();
  if (!patternRaw) {
    return null;
  }

  try {
    return new RegExp(patternRaw);
  } catch {
    throw new Error('CORS_ORIGIN_PATTERN no es una expresión regular válida.');
  }
}

/**
 * CORS_ORIGIN: orígenes exactos separados por coma (prod + local en dev).
 * CORS_ORIGIN_PATTERN (opcional): regex para subdominios de preview. Los orígenes salen solo de configuración.
 */
export function buildCorsOptions(): CorsOptions {
  const raw = process.env.CORS_ORIGIN?.trim();

  if (!raw) {
    return { origin: 'http://localhost:5173', exposedHeaders: EXPOSED_HEADERS };
  }

  const allowed = parseAllowedOrigins(raw);
  const pattern = parseOriginPattern();

  if (!pattern) {
    return { origin: allowed.length === 1 ? allowed[0] : allowed, exposedHeaders: EXPOSED_HEADERS };
  }

  return {
    exposedHeaders: EXPOSED_HEADERS,
    origin(origin, callback) {
      if (!origin) {
        callback(null, false);
        return;
      }
      if (allowed.includes(origin) || pattern.test(origin)) {
        callback(null, origin);
        return;
      }
      callback(null, false);
    },
  };
}
