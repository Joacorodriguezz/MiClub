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

La raíz (`/`) es la pantalla de ingreso. Restaura la sesión de Supabase si existe,
pide los clubes del usuario a `GET /session/organizaciones` (solo los del token), confirma
la membresía con `GET /session` y muestra el panel con el club y el rol. `/ingresar`
redirige a `/`.
`/estado` es la pantalla técnica: consulta `GET /health` y `GET /ready` usando `VITE_API_URL`.
Si `VITE_SUPABASE_URL` o `VITE_SUPABASE_ANON_KEY` están vacías o en el placeholder, la
pantalla de ingreso muestra que el equipo no está configurado y no llama a Supabase.
