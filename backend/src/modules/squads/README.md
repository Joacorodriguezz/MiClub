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

| Método | Ruta | Acceso |
|---|---|---|
| GET | `/squads` | `squad.view` |
| GET | `/squads/players?leagueId&category` (sin `category`: quienes no tienen) | `squad.view` |
| GET/PUT | `/members/:id/squads` (`category` nula: toda la liga) | dueño |
