-- Si el carnet de un socio con cuotas vencidas vale. Por defecto vale, y quien lo verifica ve que debe. Aditiva.
ALTER TABLE "organizations" ADD COLUMN "card_valid_with_debt" BOOLEAN NOT NULL DEFAULT true;
