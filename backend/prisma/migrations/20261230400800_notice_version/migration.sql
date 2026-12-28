-- Cada entrega de un aviso cambia la versión de su línea: una consulta solo cierra las versiones
-- que ya existían cuando empezó (ADR 0003). Un contador evita comparar relojes.
ALTER TABLE "webhook_events" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;
