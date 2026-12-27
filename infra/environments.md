# Registro de ambientes

No versionar secretos ni pegar tokens reales en este archivo.

**Estado (2026-12-26):** el desarrollo es **local**. El destino es **Azure**
([ADR 0001](../docs/architecture/adr/0001-nube-demo-y-produccion.md)). Vercel, Render y Supabase
**no se usan**: se descartaron. Todavía no hay ambiente en la nube de este proyecto; cuando se
aprovisione Azure se registra acá (servicio, región, URL, responsable, fecha).

## Ambientes

| Ambiente | Propósito | Datos | Secretos |
|---|---|---|---|
| Local | Desarrollo y tests | PostgreSQL 16 del compose, datos inventados | `.env` / `.env.local` (gitignored) |
| Azure (demo) | Demo educativa | _(a provisionar)_ | _(a definir en el ADR)_ |

## GitHub Actions

Los workflows no tienen secrets ni despliegan: solo verifican (lint, tipos, build, tests,
migraciones en base efímera, drift, aislamiento, imagen). No hay `MIGRATION_DATABASE_URL`,
`RENDER_DEPLOY_HOOK_URL` ni `VERCEL_*` que cargar. Si existen en el repo de GitHub, ya no los usa nadie
y conviene borrarlos desde la configuración del repo.

## Historial (reemplazado por el ADR 0001)

El checkpoint 01 (2026-09) registró Vercel (frontend), Render (API) y Supabase (Postgres, Auth, Storage)
en planes gratuitos. Ese ambiente nunca llegó a recibir la versión actual de la API (la publicada seguía
en la del checkpoint 1) y se abandona. Los identificadores de esos proyectos se omiten a propósito; si
hace falta dar de baja algo en esas cuentas, se hace desde sus paneles, no desde este repo.
