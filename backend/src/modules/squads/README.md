# Módulo: squads

Planteles: lo que ve un director técnico o su ayudante. Un **plantel** es una categoría deportiva de una liga.

- **Acceso:** el permiso `squad.view` abre la pantalla, y `squad_assignments` dice de qué planteles. Hacen falta los dos.
  El dueño ve todos. Varias personas pueden tener el mismo plantel, y una persona, varios.
- **Alcance:** lo resuelve `squadScope` en cada pedido, así quitar un plantel rige al instante. Toda ruta nueva de este módulo
  tiene que pasar por `covers`. Un plantel ajeno responde igual que uno inexistente (404).
- **Qué se muestra:** nombre, fecha de nacimiento, posición y contacto de emergencia. **No** se devuelven el DNI, la cuenta,
  las deudas ni si la persona está suspendida, porque puede delatar una deuda. Muchos jugadores son menores.
- **La categoría va por nombre:** se deriva cada temporada (ver `sports`), así el DT sigue a cargo de «Sub 13» con los
  jugadores de ese año. Si el club le cambia el nombre, hay que volver a asignarla.
- **Quién asigna:** solo el dueño, con `app_set_squad_assignments`. El rol de la API no puede escribir la tabla. Cada cambio
  queda en `audit_logs`, y salir del equipo quita los planteles.

## Partidos

- **Los minutos no se guardan:** `lineup.ts` los calcula con los titulares y los cambios cada vez que se leen. Una corrección a
  mano (`manual_minutes`) gana sobre el cálculo. Las mismas funciones rechazan formaciones imposibles.
- **Reglas por disciplina** (duración, titulares, cambios, reingreso): son el punto de partida de un partido nuevo, que se queda
  con su copia. Cambiarlas no altera lo ya jugado. Sin duración no se cuentan minutos, solo quién jugó.
- **A quién se puede citar:** a los de la misma liga que estén a cargo de quien carga. Quien ya está en el partido, queda.
- **Dos personas a la vez:** cada guardado manda la `version` que estaba viendo. Si cambió, responde 409 y no pisa nada.
- **Nada se borra:** el partido se anula y el jugador o el cambio se marcan con `removed_at`. Todo queda en `audit_logs`.
- Los totales son por **año calendario**, no por temporada: así entran los amistosos de antes de que empiece. Un partido futuro no suma.
- El socio no ve partidos ni minutos.

## Mediciones

- Estatura (milímetros) y peso (gramos), enteros. Cada medición lleva fecha y quién la tomó.
- **No se cambian:** la API no tiene permiso para modificar los valores. Si está mal, se anula y se carga otra.
- **Permiso propio** (`measurements.manage`): ni el DT ni quien carga partidos las ve si el dueño no se lo da.
- **La auditoría no guarda los valores,** solo a quién se midió y cuándo: la actividad del club la ve gente sin este permiso.
- La app no calcula ni opina: sin índice de masa corporal, sin percentiles y sin alertas.

## Antropometría

- La toma el **nutricionista**: plantilla de permisos propia, con las mediciones y la antropometría de sus categorías.
- Cada toma guarda lo que se midió: 8 pliegues, 6 perímetros, 3 diámetros, talla sentado y envergadura. Enteros, en **décimas de milímetro**.
- **Permiso propio** (`anthropometry.manage`). Trae también el de estatura y peso; al revés no: quien solo tiene ese no ve la antropometría.
- Mismas reglas que las mediciones: no se cambia, se anula; los valores no van a la auditoría; la app no calcula grasa, índices ni recomendaciones.

| Método | Ruta | Acceso |
|---|---|---|
| GET | `/squads` | `squad.view` |
| GET | `/squads/players?leagueId&category` (sin `category`: quienes no tienen) | `squad.view` |
| GET/PUT | `/members/:id/squads` (`category` nula: toda la liga) | dueño |
| GET/POST | `/squads/matches` (GET con `?leagueId&category&year`; POST idempotente por `requestId`) | `squad.view` / `matches.edit` |
| GET/PUT/DELETE | `/matches/:id` (PUT manda el partido entero; DELETE lo anula) | `squad.view` / `matches.edit` |
| GET | `/squads/players/:id/matches?year` | `squad.view` |
| GET/PUT | `/disciplines/:id/match-rules` | `pricing.manage` |
| GET/POST | `/squads/measurements` (GET: último valor de cada dato, con su fecha; POST carga todo un plantel, idempotente por `requestId`) | `measurements.manage` |
| GET | `/squads/players/:id/measurements` | `measurements.manage` |
| DELETE | `/measurements/:id` (la anula) | `measurements.manage` |
| GET/POST | `/squads/players/:id/anthropometry` (POST idempotente por `requestId`) | `anthropometry.manage` |
| DELETE | `/anthropometry/:id` (la anula) | `anthropometry.manage` |
