# 15 — Roadmap a producción

> Actualizado al **2026-12-27**. Complementa el [doc 07](07-roadmap.md) (fases de producto) con los hallazgos de las revisiones de `development` y el camino a un entorno de nube real. Las fechas son estimaciones: se recalculan cuando se cierre cada fase.

## 1. Hitos

| Hito | Fecha objetivo | Criterio de salida |
|---|---|---|
| **H1 · PRs base mergeados** | ✅ diciembre 2026 | Hecho: MVP, seguridad, login propio, permisos, disciplinas (PR #17 a #39) |
| **H2 · Muestra en entorno de demo** | **febrero 2027**, día sin definir; congelamiento dos semanas antes | Recorrido de [doc 14](14-propuestas-y-muestra.md) funcionando en Azure (demo) |
| **H3 · Producción sin clubes reales** | abril 2027 (estimada) | Entorno de producción con backups, observabilidad y permisos por club; sin datos reales |
| **H4 · Piloto con un club real** | después de H3 y de la revisión legal | Un club cobrando con su propia cuenta de Mercado Pago |

## 2. Fases

### Hecho (diciembre 2026)

- Fases A y B: consolidación, lint en CI, permisos por persona (#38), endurecimiento del login (#37).
- Login propio en lugar de Supabase Auth (#34, ADR 0002).
- MVP: padrón, importador, emisión, Mercado Pago (simulado), webhooks, reconciliación e IA (#17, #32, #35).
- Disciplinas (#36) y libreta, deudores y promesas en la API (#39).
- Permisos mínimos y SHA en Actions, `npm audit`, e2e en CI, reconciliación programada y modo demo.

### Fase C · Cobranza y pagos (antes de la muestra)

- **Mercado Pago en sandbox:** nunca se probó contra el servicio real.
- **Proveedor de IA:** elegirlo con la comparación de AID-036, que no se corrió.
- Medir la emisión con 1.500 y 5.000 cuentas.
- Pantalla de la libreta (#40) y reglas de cobro.

### Fase D · Muestra (enero–febrero)

Guion, lista de control y plan B en el [doc 14](14-propuestas-y-muestra.md). Confirmar la fecha con la cátedra.

### Fase E · Nube

Azure ([ADR 0001](architecture/adr/0001-nube-demo-y-produccion.md)). **Demo:** tope US$ 60 hasta la muestra,
primera publicación una semana antes, encendida solo para probar y esa semana, una sola copia de la API,
dirección gratuita, se acepta perder hasta un día de datos, alertas al mail del dueño.

1. Infraestructura como código ([infra/azure](../infra/azure/README.md), PR #33): escrita y ensayada en local; falta desplegarla.
2. Entornos separados (demo y producción), cada uno con su base y sus secretos.
3. Secretos en Key Vault.
4. **Producción:** perder como máximo **una hora** de datos, con restauración probada; alertas; despliegue
   con aprobación. Además, un servicio de mails real: hoy `NODE_ENV=production` no arranca.

### Fase F · Legal y operación (antes de H4)

- Revisar con un abogado los [borradores](legal/README.md) de privacidad y términos.
- Contrato de tratamiento de datos con cada proveedor y transferencia internacional (Ley 25.326, art. 12).
- Datos de menores. Recibo y factura con un contador.

### Fase G · Piloto con un club (después de H3)

- Elegir un club (D3 sigue en curso).
- Migrar su padrón con el importador, con revisión humana.
- Soporte acordado y un responsable.

## 3. Pendientes conocidos

| Pendiente | Fase |
|---|---|
| [Corregir los cinco casos de cobros e importación y verificar los PR juntos](17-revision-cobros.md) | C |
| Mercado Pago real y IA con un modelo real | C |
| Aprovisionar Azure y ajustar el Bicep | E |
| Servicio de mails | E |
| Métricas y alertas | E |
| Protección de ramas y revisión cruzada (hoy no se cumple, ver [doc 10](10-entrega-academica.md)) | ya |
| Revisión legal, supresión de datos y plazos de conservación | F |
| Alta pública de un club sin invitación | después de H3 |
| 2FA opcional | después de H3 |
| Dar de baja los proyectos viejos de Vercel, Render y Supabase desde sus paneles | ya |

## 4. Qué no está en este roadmap

- **Balanceador de carga** y topologías multi-región: fuera de alcance mientras la plataforma gestione el tráfico.
- **Asistente de consultas** como entrega obligatoria: depende de D13 y de la revisión legal.
- **Costos exactos de nube:** se verifican en las calculadoras oficiales antes de la fase E. Las cifras de las revisiones son aproximadas.

## 5. Decisiones que bloquean

1. Proveedor de IA.
2. Fecha de la muestra y de la defensa con la cátedra.
3. Región de Azure (afecta lo legal) y saldo real de créditos.
4. Identidad del socio (D7, DNI).
5. Servicio de mails (antes de producción).
