-- Código del carnet: lo único que lleva el QR. Es aleatorio (122 bits) y no dice nada por sí mismo: ni nombre, ni DNI,
-- ni club, ni una dirección. Quien lo escanee solo va a poder averiguar algo desde la cuenta de alguien del club, que
-- lo busca dentro de SU club (`withTenant` + RLS). Esa consulta todavía no existe: falta definir qué muestra.
-- Aditiva: el default completa a los socios que ya están y a los que se carguen después.
ALTER TABLE "people" ADD COLUMN "card_code" UUID NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX "people_card_code_key" ON "people"("card_code");
-- El socio lee el de su familia (la política `people_member_own` no cambia).
GRANT SELECT ("card_code") ON "people" TO "miclub_member";
