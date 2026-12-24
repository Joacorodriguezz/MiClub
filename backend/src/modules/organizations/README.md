# Módulo: organizations

**Tenant = Organization** (un club). Alta, datos, día de vencimiento y miembros (`owner`, `admin`).

- Crear un club y listar los propios ocurre antes de tener tenant: usan funciones
  `SECURITY DEFINER` de la migración del MVP.
- Solo `owner` cambia la configuración y los miembros. Un club no puede quedar sin `owner`.
- Se suma a una persona por el email de su cuenta: exige que Supabase confirme los emails.
