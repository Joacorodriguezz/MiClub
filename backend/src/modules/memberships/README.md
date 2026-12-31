# Módulo: memberships

Relación User → OrganizationMembership → Organization.

Un usuario NO es un jugador. Este módulo modela el acceso de un usuario a una
organización.

Implementado:
- Modelo `OrganizationMembership` con rol (`OWNER` / `ADMIN`) y RLS por organización
  (migración `init_tenancy`).
- Contexto de tenant: `withTenant` en `src/infrastructure/database/tenant.ts`.

Invitaciones y cuenta del socio (ADR 0002):
- `invitations.routes.ts`: el OWNER invita personal administrativo; el personal invita a socios (una persona del
  padrón). Token de 256 bits, un solo uso, vence a los 7 días, guardado como SHA-256. El link se muestra solo a
  quien invitó y solo con el transporte `outbox` (desarrollo). Aceptar: `/api/v1/public/invitations/{preview,accept}`.
- `member.routes.ts`: `/api/v1/me/...`, solo lectura de lo propio (personas, cuentas, cuotas, pagos) y el inicio de
  un pago. El aislamiento lo hace la base: rol `miclub_member` y políticas por club **y** vínculo (`withMember`).
- El vínculo cuenta ↔ persona sale **solo** de aceptar una invitación; nunca de conocer un DNI o un mail.
- El código del carnet de otro solo lo da la ficha, y con «Ver deudas y pagos»: leído, dice si está al día.
- El carnet lo verifica cualquiera del equipo (`GET /cards/:code`, `staff`): nombre, tipo de socio y si está al día. Fuera del equipo, la respuesta es la misma que con un código inexistente.

Pendiente:
- permisos por rol (el dueño asigna permisos a tesorero y cobradores)
