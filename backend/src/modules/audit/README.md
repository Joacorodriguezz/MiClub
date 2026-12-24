# Módulo: audit

`audit()` guarda quién, cuándo, qué entidad, qué acción y los valores antes y después, en la
misma transacción que el cambio. La tabla `audit_logs` no admite UPDATE ni DELETE.
`GET /api/v1/audit-logs` devuelve lo último. Sin usuario, el autor fue el sistema.
