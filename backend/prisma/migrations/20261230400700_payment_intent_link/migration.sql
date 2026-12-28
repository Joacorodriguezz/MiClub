-- Cada cobro en línea recuerda de qué intención salió. Los anteriores quedan sin vínculo: no se
-- puede saber sin adivinar, y el ledger no se reescribe. La FK incluye el club.
CREATE UNIQUE INDEX "payment_intents_organization_id_id_key" ON "payment_intents" ("organization_id", "id");
ALTER TABLE "payments" ADD COLUMN "intent_id" UUID;
CREATE INDEX "payments_organization_id_intent_id_idx" ON "payments" ("organization_id", "intent_id");
ALTER TABLE "payments" ADD CONSTRAINT "payments_organization_id_intent_id_fkey"
    FOREIGN KEY ("organization_id", "intent_id") REFERENCES "payment_intents" ("organization_id", "id")
    ON DELETE RESTRICT ON UPDATE NO ACTION;
