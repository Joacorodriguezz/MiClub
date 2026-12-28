import { isIPv4, isIPv6 } from 'node:net';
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

/**
 * Con IPv6, quien tiene una línea doméstica tiene un /64 entero (2^64 direcciones): contar por dirección
 * completa dejaría sin efecto los topes por IP. Todas las de un mismo /64 cuentan como una; una IPv4
 * mapeada (`::ffff:1.2.3.4`) es la IPv4.
 */
export function normalizeIp(ip: string): string {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip)?.[1];
  if (mapped && isIPv4(mapped)) return mapped;
  if (!isIPv6(ip)) return ip;
  const [head = '', tail = ''] = ip.split('%')[0]!.toLowerCase().split('::');
  const first = head ? head.split(':') : [];
  const last = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...first, ...Array(8 - first.length - last.length).fill('0'), ...last] : first;
  return `${groups.slice(0, 4).map((g) => Number.parseInt(g, 16).toString(16)).join(':')}::/64`;
}

export const stampClientIp: RequestHandler = (req, _res, next) => {
  const ip = req.ip || req.socket.remoteAddress;
  req.headers[CLIENT_IP_HEADER] = ip ? normalizeIp(ip) : 'unknown';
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
