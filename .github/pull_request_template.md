## Qué hace

<!-- Descripción en una o dos frases -->

## Por qué

<!-- Problema que resuelve. Link a la tarea del tablero -->

## Cómo probarlo

<!-- Pasos concretos para verificarlo -->

## Checklist

- [ ] Respeta las reglas no negociables del [CLAUDE.md](../CLAUDE.md)
- [ ] Las consultas de negocio respetan el contexto de `organization_id` y RLS. Las tablas nuevas por club tienen prueba de aislamiento.
- [ ] Si cambian cobros o importaciones, se probaron los reintentos y los cambios de datos entre pasos que correspondan ([casos de referencia](../docs/17-revision-cobros.md)).
- [ ] Si cambia un contrato de API, se verificaron sus consumidores y se identificaron los PR relacionados.
- [ ] Los montos se manejan en enteros (centavos)
- [ ] Ningún registro de dinero se modifica con `UPDATE`; las correcciones son contraasientos
- [ ] Tests agregados o actualizados
- [ ] Si un asistente de IA participó en el diseño, hay entrada en [AI-DECISIONS.md](../AI-DECISIONS.md)

## Revisión

<!-- Este PR NO lo mergea su autor. Asignar a otro integrante del equipo. -->
