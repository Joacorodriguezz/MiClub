# 16 — Design system mínimo

> Lenguaje visual del frontend de MiClub. Define tokens, componentes y reglas de uso
> para que las pantallas nuevas se vean como parte del mismo producto sin rediseñar
> nada. Código: `frontend/src/app/tokens.css`, `frontend/src/shared/components/`.

## Dirección

**Cancha de barrio.** MiClub lo usa el tesorero o el secretario de un club social y
deportivo, muchas veces desde el celular, en la sede o en la cantina. La interfaz toma
prestados dos elementos de ese mundo y nada más:

- **La camiseta:** un azul de club (`--color-club`) para la acción principal y la
  barra del club, con una **franja amarilla** (`--color-franja`) como firma visual.
  Como franja de marca aparece en dos lugares: debajo del nombre MiClub y debajo de la
  barra del club. Además se reutiliza en dos señales de interacción: el borde izquierdo
  de una opción de club al pasar el mouse y el halo interior del anillo de foco. Fuera de
  esos cuatro usos no aparece.
- **El marcador:** la tipografía condensada de los tableros (`--font-display`) para
  títulos e importes. El resumen de la cuenta corriente se arma como un marcador: estado
  arriba, deuda grande, el resto al costado.

Lo que **no** hacemos: gradientes, sombras en todas las tarjetas, íconos decorativos,
etiquetas en mayúsculas sostenidas, colores de estado sin texto.

## Tokens

Todos viven en `frontend/src/app/tokens.css` como variables CSS. Fuera de ese archivo no
hay colores escritos a mano.

### Color

| Token | Valor | Uso | Contraste |
|---|---|---|---|
| `--color-tribuna` | `#edf0ea` | Fondo de página | — |
| `--color-surface` | `#ffffff` | Formularios, tablas, tarjetas | — |
| `--color-ink` | `#14241e` | Texto principal | 14.0:1 sobre tribuna |
| `--color-muted` | `#4a5751` | Texto secundario, encabezados de tabla | 6.6:1 sobre tribuna |
| `--color-line-strong` | `#76817c` | Borde de campos editables | 4.0:1 sobre blanco (pide 3:1) |
| `--color-line` | `#c5cec8` | Borde de contenedores (no interactivos) | decorativo |
| `--color-line-soft` | `#dde3de` | Separadores internos | decorativo |
| `--color-club` | `#1b3a6b` | Botón principal, barra del club, links, anillo de foco | 11.3:1 con blanco |
| `--color-club-strong` | `#12294d` | Hover del azul | — |
| `--color-club-tint` | `#e3e9f3` | Hover de botón secundario y de opciones | 9.2:1 con azul |
| `--color-franja` | `#e8b10a` | Franja de marca y halo de foco. **Nunca texto** | — |
| `--color-ok-ink` / `--color-ok-bg` | `#1c6235` / `#e0f0e4` | Al día | 6.2:1 |
| `--color-bad-ink` / `--color-bad-bg` | `#9e2418` / `#fbe4df` | En mora, vencido, error | 6.4:1 |
| `--color-neutral-ink` / `--color-neutral-bg` | `#3f4a45` / `#e3e8e4` | Sin movimientos, informativo | 7.4:1 |

Todos los pares de texto cumplen **AA** (4.5:1) y la mayoría AAA. Los contrastes se
calcularon con la fórmula de luminancia relativa de WCAG 2.x.

### Tipografía

| Token | Valor | Uso |
|---|---|---|
| `--font-body` | `system-ui`, Segoe UI, Roboto… | Texto corrido, etiquetas, botones |
| `--font-display` | Bahnschrift, DIN Alternate, Roboto Condensed, Arial Narrow | Títulos, nombre del club, importes del marcador |
| `--font-mono` | `ui-monospace`, Cascadia Mono, Consolas | Solo datos técnicos (`/estado`) |

Todas son fuentes del sistema: no se descarga nada, la app carga igual en un celular con
datos limitados. Los títulos usan `font-stretch: 87.5%` (Bahnschrift es variable y se
condensa; las otras ignoran la propiedad sin romper nada).

Escala: `--text-sm` 15 px · `--text-base` 17 px · `--text-lg` 20 px · `--text-xl` 26 px ·
`--text-2xl` 36 px. El texto base es 17 px a propósito: se lee en un celular sin zoom.

**Importes:** siempre con la clase `.amount` (`font-variant-numeric: tabular-nums`), para
que los dígitos de una columna queden alineados. En tablas van alineados a la derecha.
Otros números que conviene alinear pero no son dinero (fechas) usan `.tabular`, que tiene
el mismo trazo sin el significado de importe.

La pila de `--font-display` incluye `sans-serif-condensed` (Roboto Condensed en Android)
antes del `sans-serif` genérico.

### Espaciado, radios, sombras

- Espaciado en escala de 4 px: `--space-1` (4) a `--space-7` (48).
- Radios: `--radius-control` 4 px (botones, campos), `--radius-panel` 6 px (tarjetas,
  marcador), `--radius-badge` circular (solo el badge de estado). La diferencia es
  intencional: los contenedores no tienen el mismo radio que lo que contienen.
- Sombra: una sola, `--shadow-raised`, y solo la usa la barra del club. Las tarjetas
  se separan con borde, no con sombra.
- `--control-min-height: 44px`: alto mínimo de todo lo que se toca.

## Componentes

Se importan desde `frontend/src/shared/components`. Los estilos están en
`components.css`, que solo lee tokens.

### `Button`

```tsx
<Button type="submit" block>Entrar</Button>
<Button variant="secondary" onClick={salir}>Salir</Button>
```

- `primary` (por defecto): la acción que avanza el flujo. **Una por pantalla o sección.**
- `secondary`: salir, volver, reintentar. Borde azul sin relleno.
- `block`: ancho completo; usarlo en formularios angostos (ingreso).
- Mientras la acción corre, `disabled` y el texto en gerundio (`Entrando…`).
- El texto dice qué pasa: "Consultar cuenta", no "Enviar".

### `Field`

```tsx
<Field label="Email" type="email" autoComplete="username" required
  errorId={hayError ? 'ingreso-error' : undefined} />
```

- La etiqueta siempre visible y asociada con `htmlFor`/`id` (generado con `useId`).
  No se usan placeholders como etiqueta.
- `errorId` apunta al `Notice` que explica el error: marca `aria-invalid` y lo suma a
  `aria-describedby`. El campo inválido muestra borde y barra izquierda en rojo.
- `hint` para una ayuda corta debajo del campo. Disponible, todavía sin uso en pantallas.

### `Card`

```tsx
<Card title="Cargos">…</Card>
```

Agrupa un tema (cargos, pagos, un chequeo técnico). Fondo blanco, borde, sin sombra.
`level` elige `h2` o `h3` según la jerarquía de la pantalla. El título nombra la sección
para lectores de pantalla (`aria-labelledby` con un id de `useId`). **No** se usa para encerrar
cada párrafo ni como decoración: si una pantalla tiene una sola cosa, no necesita tarjeta.

### `DataTable`

```tsx
<DataTable caption="Cargos de la cuenta" columns={chargeColumns} rows={charges}
  rowKey={c => c.id} rowTone={c => (c.overdue ? 'bad' : undefined)} />
```

- Tabla semántica (`<table>`, `<th scope="col">`, `<caption>` oculto visualmente) con
  roles ARIA explícitos (`table`, `rowgroup`, `row`, `columnheader`, `cell`): al apilar
  las celdas con `display: block`, algunos navegadores dejan de exponer la tabla y los
  roles la mantienen para lectores de pantalla.
- Columnas con importes: `align: 'end'`.
- En pantallas de hasta 640 px cada fila se apila como bloque: la primera celda hace
  de título y el resto muestra su encabezado al lado (`data-label`). Las celdas vacías
  no ocupan línea.
- `rowTone: 'bad'` agrega una barra roja a la izquierda de la fila. Es refuerzo: la fila
  tiene que decir el estado con texto en alguna celda (badge "Vencido").

### `StatusBadge`

```tsx
<StatusBadge tone="ok">Al día</StatusBadge>
<StatusBadge tone="bad">En mora</StatusBadge>
<StatusBadge tone="neutral">Sin movimientos para esta cuenta</StatusBadge>
```

Estado con **color, forma y texto**. La marca (✓, !, –) ayuda a quien no distingue rojo
de verde; está oculta a lectores de pantalla porque el texto ya lo dice. Tonos:

| Tono | Cuándo |
|---|---|
| `ok` | Cuenta al día, chequeo técnico correcto |
| `bad` | En mora, cargo vencido, chequeo con error |
| `neutral` | Sin movimientos o sin información suficiente |

El estado lo decide el servidor (regla 5 de `CLAUDE.md`): el badge solo lo muestra.

### `Notice`

```tsx
<Notice id="cuenta-error">No encontramos esa cuenta en el club.</Notice>
```

Aviso en bloque con barra izquierda. `tone="error"` (por defecto) usa `role="alert"` y se
anuncia; `tone="info"` usa `role="status"` (disponible, todavía sin uso en pantallas). Los textos de error dicen qué pasó y qué hacer,
en español y sin disculpas ("Revisá tu conexión y volvé a intentar").

### `EmptyState`

```tsx
<EmptyState>Sin pagos registrados.</EmptyState>
```

Para listas sin filas. Borde punteado y texto secundario, sin ilustraciones. Si hay una
acción posible, el texto la nombra.

## Piezas de pantalla (no reutilizables todavía)

- **Marca** (`.brand`): "MiClub" en display azul con la franja debajo. Encabeza toda
  pantalla.
- **Barra del club** (`.club-bar`): azul con franja inferior; nombre del club, rol y
  "Salir". En celular ocupa todo el ancho.
- **Selector de club** (`.club-list`, `.club-option`): lista con separadores; al pasar el
  mouse aparece la franja a la izquierda. Cada opción mide al menos 56 px.
- **Marcador** (`.marcador`): resumen de la cuenta corriente. Borde superior del color del
  estado, `StatusBadge` como título, "Deuda total" en 36 px y "Vencido" / "Saldo a favor"
  al costado (abajo en celular, en dos columnas).

Si una pantalla nueva necesita una de estas piezas, conviene pasarla a componente antes de
copiarla.

## Accesibilidad (piso, no extra)

- Contraste AA en todos los pares de texto (tabla de color).
- Objetivos táctiles de 44 px como mínimo (`--control-min-height`).
- Foco visible en todo lo interactivo: anillo azul de 3 px con halo amarillo por dentro.
  Sobre la barra azul del club el anillo pasa a blanco. En un campo con error se suman
  la marca roja y el halo de foco.
- Etiquetas asociadas a cada campo; errores vinculados con `aria-describedby`.
- Estados con texto, nunca solo color.
- `lang="es"` en el documento y textos de interfaz en español rioplatense.

## Montos

Los importes llegan en **centavos enteros** y se formatean con `pesos()` de
`features/finance/statement.ts`: `Intl.NumberFormat('es-AR')` sobre la parte entera con
`BigInt` y los centavos pegados como texto. El design system no toca esa función; solo
define cómo se ven los números (`.amount`, tabulares, alineados a la derecha en tablas).

## Cómo agregar algo

1. ¿Lo resuelve un componente existente? Usarlo.
2. ¿Falta un color o un tamaño? Agregar el token en `tokens.css` con su uso y contraste
   en el comentario, y sumarlo a la tabla de este documento.
3. ¿Es un componente nuevo? Va a `shared/components/`, usa solo tokens y se documenta
   acá con un ejemplo y la regla de cuándo usarlo.
