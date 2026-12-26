import type { RequestHandler } from 'express';
import { isProductionLike } from '../../config/environment';

/**
 * Cabecera interna con la IP del cliente. La única fuente es esta función: borra lo que
 * mande el cliente y la completa con `req.ip`, que Express calcula según `trust proxy`
 * (`TRUST_PROXY`): solo se lee `X-Forwarded-For` de los proxies de confianza. Un
 * `X-Forwarded-For` o `X-Real-IP` falsificado por el cliente no cambia la IP con la que se
 * cuenta el límite de intentos. Better Auth la lee con `ipAddressHeaders`.
 */
export const CLIENT_IP_HEADER = 'x-miclub-client-ip';

export const stampClientIp: RequestHandler = (req, _res, next) => {
  req.headers[CLIENT_IP_HEADER] = req.ip || req.socket.remoteAddress || 'unknown';
  next();
};

/**
 * `TRUST_PROXY`: cantidad de proxies de confianza delante de la API (`1`), o una lista de
 * IP/CIDR separadas por coma (`10.0.0.0/8,loopback`). Sin configurar: en producción, 1
 * (el balanceador del hosting); solo en `development` y `test` explícitos, ninguno.
 */
export function readTrustProxy(env: NodeJS.ProcessEnv = process.env): boolean | number | string[] {
  const raw = env.TRUST_PROXY?.trim();
  if (!raw) return isProductionLike(env) ? 1 : false;
  if (/^\d+$/.test(raw)) return Number(raw);
  if (raw === 'false') return false;
  return raw.split(',').map((entry) => entry.trim()).filter(Boolean);
}
