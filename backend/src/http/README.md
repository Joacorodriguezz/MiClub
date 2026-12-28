# http

Armado de las rutas del equipo de un club. Está por encima de los módulos: puede importar `modules/`,
`shared/` e `infrastructure/`.

- `tenant-route.ts` — `tenantRoute(auth, permiso, handler)`: sesión, club, permiso y respuesta JSON.
- `route-access.ts` — chequeo de arranque: ninguna ruta del equipo queda sin permiso declarado.

Lo que no conoce a ningún módulo (errores, CORS de origen, contexto del tenant) sigue en `shared/http/`.
