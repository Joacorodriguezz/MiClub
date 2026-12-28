-- Un checkout que se está preparando en el proveedor cuenta como abierto (ADR 0003). Con
-- vencimiento, para que una caída no lo deje así. Solo agrega una columna.
ALTER TABLE "payment_intents" ADD COLUMN "preparing_until" TIMESTAMPTZ(6);
