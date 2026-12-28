-- Proveedor, costo entero y reintentos de cada llamada a la IA. Las filas anteriores son de Claude.
ALTER TABLE "ai_calls"
    ADD COLUMN "provider" TEXT NOT NULL DEFAULT 'claude',
    ADD COLUMN "cost_micro_usd" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 1;
