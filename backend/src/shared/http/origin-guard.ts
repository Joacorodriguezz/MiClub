import type { RequestHandler } from 'express';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Defensa contra CSRF para todo lo que cambia estado (`POST`, `PUT`, `PATCH`, `DELETE`).
 *
 * La sesión vive en una cookie `HttpOnly` + `SameSite=Lax`, que ya no viaja en pedidos
 * cruzados que cambian estado; esto es la segunda capa. Un navegador siempre manda `Origin`
 * en esos pedidos: si está y no es uno de los orígenes de confianza, se rechaza. Sin `Origin`
 * solo pasa quien no es un navegador en un pedido entre sitios (curl, los avisos de Mercado
 * Pago, otro servidor): `Sec-Fetch-Site: cross-site` sin `Origin` se rechaza igual.
 *
 * La API de negocio (`/api/v1`) además se autentica con un `Authorization: Bearer`, que un
 * sitio ajeno no puede poner sin que el navegador pida permiso (CORS). Esto no lo reemplaza.
 */
export function originGuard(trustedOrigins: readonly string[]): RequestHandler {
  const trusted = new Set(trustedOrigins.map((origin) => origin.replace(/\/+$/, '').toLowerCase()));
  return (req, res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    const origin = req.get('origin');
    const allowed = origin
      ? trusted.has(origin.replace(/\/+$/, '').toLowerCase())
      : req.get('sec-fetch-site') !== 'cross-site';
    if (allowed) return next();
    res.status(403).json({ error: 'Origen no permitido' });
  };
}
