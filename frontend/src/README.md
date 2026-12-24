# frontend/src

Una sola aplicación React + Vite para el MVP (no apps separadas por rol). La
separación entre contextos se resuelve con **layouts, rutas, permisos y features**.

Tres contextos principales (ver `layouts/`):

- **Platform** (`PlatformLayout`) — panel de administración de MiClub SaaS.
- **Organization** (`OrganizationLayout`) — panel administrativo del club.
- **Portal** (`PortalLayout`) — portal de jugador, socio o responsable.

Carpetas:

- `app/` — composición raíz de la app (router, providers).
- `features/` — código por dominio (auth, organizations, people, sports, finance,
  payments, platform).
- `layouts/` — los tres contextos de arriba.
- `pages/` — pantallas montadas por el router.
- `shared/` — components, hooks, api, utils, types realmente transversales.
- `assets/` — estáticos.

Hoy existen el panel del club (`app/AdminApp.tsx`) y la página pública `/pagar/:token`, que se
descarga sin el código de administración. `/estado` muestra `/health` y `/ready`.

- Los pedidos pasan por `useClub()` (con token y club) o por `request()` (públicos).
- Los importes viajan en centavos enteros. `pesos()` y `parsePesos()` son la única conversión.
- Sin `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY`, el ingreso avisa que falta configurarlo.
