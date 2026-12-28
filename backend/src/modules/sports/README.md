# Módulo: sports

Disciplinas por club, ligas, temporadas, tablas de equivalencias de categoría e inscripciones. Nada hardcodeado.

- **Categoría deportiva = derivada.** Sale de la fecha de nacimiento, la liga y la temporada (`categories.ts`,
  función pura). No existe como campo editable; la excepción manual es una referencia auditada a una equivalencia confirmada.
- **Cambio de temporada:** `copyEquivalences` copia la tabla corrida un año como borrador; el club la revisa y la
  confirma. No mueve socios ni toca cargos.
- **Inscripción** (`enrollments.service.ts`): exige fecha de nacimiento (API + trigger); la baja cierra con `endedOn`.
- Todo cambio de configuración queda en `audit_logs`. Todas las tablas llevan RLS forzado; el socio ve solo sus inscripciones.
- No confundir con `Category` (tipo de socio, módulo `people`).

## API (`/api/v1`)

| Método | Ruta |
|---|---|
| GET/POST | `/disciplines`; PATCH `/disciplines/:id`; POST `/disciplines/:id/leagues`; PATCH `/leagues/:id` |
| GET/POST | `/seasons`; PATCH `/seasons/:id` |
| GET/POST | `/leagues/:id/equivalences` (GET con `?seasonId`); POST `.../copy`, `.../confirm`, `.../reopen` |
| PATCH/DELETE | `/equivalences/:id` (solo borradores) |
| GET/POST | `/people/:id/enrollments`; POST `/enrollments/:id/end` |
| PUT/DELETE | `/enrollments/:id/category-exception` |
