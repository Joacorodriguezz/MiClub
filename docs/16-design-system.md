# 16 — Sistema visual del frontend

La interfaz es la **libreta de cuotas** del club: un casillero por mes, que se sella al pagar. El dueño la eligió
entre tres direcciones (B2, AID-045). Reemplaza al talonario, del que no queda nada.

Código: `frontend/src/app/index.css` (tokens y lo que ve quien paga), `app/admin.css` (club y cuenta del socio),
`shared/components/`, `features/libreta/` y `shared/utils/theme.ts`.

## Cómo se lee un casillero

| Estado | Dibujo |
|---|---|
| Pagado | Sello redondo del color del club, con el día del pago |
| Debe | Casillero lleno de tinta, con el importe |
| Pagó una parte | Mitad de abajo llena, con lo que falta |
| Beca total | Aro |
| No se cobra | Guion |
| Anulado | Borde gris y tachado |
| Sin emitir | Casillero vacío |

**La deuda va siempre en tinta**, nunca en rojo ni en el color del club: hay clubes rojos. Lo mismo dice, en chico, la
miniatura de doce meses de la lista de deudores. Cada casillero tiene además su frase para lectores de pantalla.

## Color del club

El club elige un color obligatorio y otro opcional. `clubTheme(color, segundo)` calcula todo lo demás y garantiza AA
(4,5:1) con cualquier par, incluidos amarillo y blanco. Sin segundo color usa uno derivado del primero. `theme.test.ts`
lo verifica.

| Token | Uso |
|---|---|
| `--club`, `--sobre-club` | Banda superior y sello, y el texto encima |
| `--segundo` | Franja bajo la banda |
| `--tinta`, `--gris` | Texto y deuda; texto secundario |
| `--fuerte` | Links |
| `--accion` | Botón principal |
| `--borde` | Contorno del sello y del botón cuando el color es muy claro |
| `--suelo`, `--linea` | Fondo de casilleros y selección; divisores |
| `--error` | Errores y acciones sin vuelta. No cambia con el club |
| `--e1` a `--e6`, `--lado`, `--pie` | Espacios, aire a los costados y alto de la navegación |

Tipografía: **Chivo** (Omnibus-Type, licencia OFL), 400 a 900, servida por la app. Importes siempre tabulares.

## Piezas

- `features/libreta/LibretaView.tsx`: `LibretaRow` (un año de una cuota), `Strip` (miniatura), `Tenths` (diez casilleros
  para un porcentaje), `Legend`.
- `shared/components/ui.tsx`: `Notice`, `Field`, `Loading`, `Loaded`, `Money`, `Table`, `Section`, `ClubLine`.
- `shared/components/layout.tsx`: `PageHeader`, `Back`, `Empty`, `Done`. `Dialog.tsx`: `Dialog` y `Confirm`.
- `shared/components/Split.tsx`: lista y ficha. En el celular son dos pantallas y al volver la lista queda donde estaba;
  desde 1000 px van lado a lado, con teclado (`/`, flechas, espacio, `P`).
- `features/permissions/AccessContext.tsx`: `useAccess().can()` y `Needs`. Lo que la persona no puede hacer no aparece.

## Reglas

1. Celular primero: 390 y 360 px sin desborde. Objetivos táctiles de 44 px.
2. Una acción principal por pantalla. Lo que no es de todos los días está en «El club».
3. Nada de métricas en fila, tarjetas apiladas, círculos pastel ni sombras decorativas. Se separa con aire y líneas.
4. Ningún estado se dice solo con color. Foco visible, `<dialog>` con título y `prefers-reduced-motion` respetado.
5. Toda pantalla tiene su estado de carga, vacío y error, y el vacío dice qué hacer.
6. Los importes llegan en centavos enteros: `pesos()` y `parsePesos()` son la única conversión, y los totales los calcula
   la API.
7. Preparar un aviso no es avisar: se anota recién al abrir WhatsApp.
8. El QR del carnet abre `/c/<código>`, con un código opaco. El equipo del club ve nombre, tipo de socio, disciplina con su categoría y si está al día; cualquier otra persona, lo mismo que con un código inexistente. «Al día» es de cada socio, no de la familia. Lo que es de la cuenta cuenta para quien figura como titular o, si no hay, para el adulto de más edad; si no se puede saber, no marca a nadie y el equipo ve «La familia tiene un cargo sin pagar». Con cuotas vencidas el carnet vale y avisa, salvo que el club elija lo contrario.
9. El nombre del medio de cobro no se escribe en las pantallas: viene de la API (`paymentMethod`, `providerName`).
9. Un color o tamaño nuevo entra como token. Si depende del club, se calcula en `theme.ts` con su test.
10. Roles en castellano (`features/organizations/roles.ts`); ADMIN no equivale a tesorero.
