# 16 — Sistema visual del frontend

> Describe el sistema visual que hoy tiene el frontend: el **talonario del club**. Es
> el del rediseño (PR #18), con color propio por club. Hubo un segundo sistema
> ("cancha de barrio", con `tokens.css` y componentes `Button`, `Card`, `DataTable`,
> `StatusBadge`, `EmptyState`) que se integró junto con este y se **eliminó**: dos sistemas
> en el mismo bundle se pisaban. Si hace falta uno de esos componentes, se construye sobre los
> tokens de abajo, no se recupera el viejo.
>
> Código: `frontend/src/app/index.css` (tokens y base), `frontend/src/app/admin.css`
> (solo el panel), `frontend/src/shared/components/`, `frontend/src/shared/utils/theme.ts`.

## Dirección

La interfaz imita el **talonario** de cuotas de un club. Cada cuota es un cupón con su talón.
Los colores de estado salen de las copias del talonario y significan siempre lo mismo:

| Estado | Fondo / tinta | Significa |
|---|---|---|
| Verde | `--verde` / `--verde-tinta` | Cobrado, al día |
| Rosa | `--rosa` / `--rosa-tinta` | Vencido, error, acción destructiva |
| Amarillo | `--amarillo` / `--amarillo-tinta` | Por hacer, aviso |

El **color del club** tiñe el menú, las acciones y el escudo. Los tres colores de estado
**no cambian** con el club.

Lo que no hacemos: gradientes, íconos decorativos, colores de estado sin texto ni ícono.

## Tokens

Viven en `:root` de `app/index.css`. Los nombres están en español, como el dominio.

| Grupo | Tokens |
|---|---|
| Marca y acción | `--cancha` (barra/escudo), `--sobre` (texto sobre `--cancha`), `--boton`, `--boton-oscuro`, `--boton-borde`, `--accion` (links y acento), `--tinte`, `--banderin` |
| Superficies y texto | `--cal` (fondo de página), `--hoja` (tarjetas y tablas), `--tinta`, `--gris`, `--suave`, `--linea`, `--borde` (borde de campos) |
| Estados | `--verde`, `--verde-tinta`, `--rosa`, `--rosa-tinta`, `--amarillo`, `--amarillo-tinta` |
| Espaciado | `--e1` a `--e7` (0,25 rem a 3,5 rem) |
| Radios | `--r-control` (campos y botones), `--r-hoja` (cupones y hojas) |
| Tipografía | `--titulares` (Archivo, solo peso 700, para títulos e importes), `--texto` / `--sistema` (Segoe UI y sistema) |

Sin club, la paleta es **neutra a propósito** (`#24282d`): MiClub no lleva el color del rival de
nadie.

### Color por club (`shared/utils/theme.ts`)

El club elige cualquier color `#rrggbb`. `clubTheme()` calcula las variables de la tabla a partir de
él y garantiza **AA** (4,5:1): oscurece el color hasta que el texto blanco se lea, usa tinta si el
color es muy claro y ajusta el tono de los links. `useClubColor()` las aplica. Un color inválido o
ausente deja la paleta neutra. `theme.test.ts` verifica la legibilidad con colores de prueba.

## Componentes (`shared/components/`)

| Pieza | Archivo | Uso |
|---|---|---|
| `Notice` | `ui.tsx` | Aviso con ícono. `kind`: `bad` (`role="alert"`), `ok`, `info` (`role="status"`). No dibuja nada si no hay mensaje |
| `Field` | `ui.tsx` | Etiqueta + control + ayuda, asociados |
| `Loading`, `Loaded` | `ui.tsx` | Estado de carga y de error de una consulta (`useQuery`) |
| `Money` | `ui.tsx` | Importe en centavos, tabular; `strong` y `big` |
| `Table` | `ui.tsx` | Tabla con `caption`, encabezados y filas clicables; se apila en celular |
| `Section` | `ui.tsx` | Bloque titulado con acciones |
| `Stub`, `Crest` | `ui.tsx` | Talón del cupón y escudo del club |
| `PageHeader`, `Empty`, `Done` | `layout.tsx` | Encabezado de pantalla, estado vacío y confirmación de una acción |
| `Dialog`, `Confirm` | `Dialog.tsx` | Acciones en `<dialog>`; lo definitivo pasa por `Confirm` y explica la consecuencia |
| Íconos | `icons.tsx` | SVG de trazo; `aria-hidden`, siempre con texto al lado |

Botones, etiquetas (`.tag`), cupones (`.ticket`) y sello (`.stamp`) son clases de `index.css`, no
componentes: `button`, `button.secondary`, `button.danger`, `button.link`, `button.wide`.

## Accesibilidad (piso, no extra)

- Contraste AA en pares de texto, también con cualquier color de club.
- Objetivos táctiles de 44 px como mínimo (`min-height: 2.75rem` en botones).
- Foco visible en todo lo interactivo (`:focus-visible`, anillo de 3 px).
- Enlace "Ir al contenido" en el panel; `<dialog>` con `aria-labelledby`.
- Etiquetas asociadas a cada campo. Estados con texto, nunca solo color.
- Roles con nombre en castellano (`features/organizations/roles.ts`): OWNER es
  "Administrador del club" y ADMIN es "Rol administrativo". Un rol desconocido no se muestra
  crudo ("Sin rol asignado"). ADMIN no equivale a tesorero.
- `lang="es"` en el documento y textos en español rioplatense.

## Montos

Los importes llegan en **centavos enteros** y se formatean con `pesos()` de
`shared/utils/format.ts` (BigInt, sin float; los negativos llevan el signo adelante, por ejemplo
`-$ 15.000,50`). `parsePesos()` lee lo que escribe la persona en formato argentino. Son la única
conversión: ninguna pantalla divide por 100.

## Cómo agregar algo

1. ¿Lo resuelve un componente existente? Usarlo.
2. ¿Falta un color o un tamaño? Agregar el token en `:root` de `index.css`, con su uso, y sumarlo a
   la tabla de este documento. Si depende del club, calcularlo en `theme.ts` y cubrirlo en
   `theme.test.ts`.
3. ¿Es un componente nuevo? Va a `shared/components/`, usa solo tokens y se documenta acá.
