# Módulo: organizations

**Tenant = Organization** (un club). Alta, datos, día de vencimiento y miembros (`owner`, `admin`).

- Crear un club y listar los propios ocurre antes de tener tenant: usan funciones
  `SECURITY DEFINER` de la migración del MVP.
- `color` es opcional y va en `#rrggbb`. El frontend calcula el resto de la paleta.
- Solo `owner` cambia la configuración y los miembros. Un club no puede quedar sin `owner`.
- Se suma a una persona por el email de una cuenta que ya existe (`POST /members`) o, lo habitual, por una invitación
  (`POST /members/invitations`, módulo `memberships`): la persona define su contraseña al aceptar.
