# Módulo: people

Padrón. **Account** es la unidad de cobro (una persona o un grupo familiar), **Person** es cada
socio y **Category** define cuánto paga.

- Un cambio de precio es una fila nueva con su vigencia (`category_prices`): no toca lo emitido.
- El DNI es opcional y único por club entre quienes no están de baja.
- La baja de un socio es lógica y definitiva. Si vuelve, se da de alta de nuevo.

Rutas en `people.routes.ts`: `/accounts`, `/people`, `/categories`, `/accounts/export.csv` y `/people/export.csv`.

`directory.service.ts` es el padrón por persona: disciplinas vigentes con su categoría y la deuda de cada una, sin sumar la
de quienes comparten la cuenta.
