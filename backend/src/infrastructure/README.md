# infrastructure

Adaptadores tecnológicos, **no reglas de negocio**. Aquí vive el detalle de "cómo"
se habla con el mundo exterior; el "qué" del dominio vive en `modules/`.

- `database/` — cliente Prisma / conexión a Postgres, helpers de tenant/RLS.
- `payments/` — `provider.ts` es la interfaz; `mercadopago.ts`, la única implementación.
- `jobs/` — cola en Postgres y worker, sin Redis.
- `crypto/` — cifrado de tokens (AES-256-GCM) y firma de links y estados.
- `logging/`, `observability/` — logs estructurados sin datos personales y Sentry.
