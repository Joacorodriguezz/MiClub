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

- `app/index.css` tiene los tokens y lo que usa la página de pago; `app/admin.css`, lo del panel. Los
  colores siguen las copias del talonario: verde cobrado, rosa vencido, amarillo por hacer.
- La tipografía es Archivo (Omnibus-Type, licencia OFL), servida desde `assets/fonts/` y recortada al
  español. Quien paga solo descarga la de titulares (9 kB).
- Las acciones abren un `Dialog` (`shared/components/`) y las definitivas pasan por `Confirm`.
- Los pedidos pasan por `useClub()` (con token y club) o por `request()` (públicos).
- Los importes viajan en centavos enteros. `pesos()` y `parsePesos()` son la única conversión.
- La API se llama por el mismo origen (`/api/...`; proxy de Vite en desarrollo y de nginx en el contenedor). La sesión es una
  cookie `HttpOnly` que el JavaScript no lee; el JWT de 5 minutos vive solo en memoria y no hay nada de la sesión en `localStorage`.
