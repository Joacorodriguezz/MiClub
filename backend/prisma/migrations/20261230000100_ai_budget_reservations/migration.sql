-- Reserva del presupuesto de IA por club. Antes se miraba lo gastado y después se llamaba al
-- proveedor: varios trabajos a la vez pasaban el control juntos y el club se excedía.
--
-- Ahora cada llamada reserva (con un lock por club, en la misma transacción) lo máximo que puede
-- gastar; al terminar se registra lo gastado en `ai_calls` y la reserva se libera. No se borra:
-- se marca `released_at`. Una reserva sin liberar (proceso que murió) deja de contar a los 10 minutos.
CREATE TABLE "ai_reservations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "task" TEXT NOT NULL,
    "tokens" INTEGER NOT NULL,
    "cost_micro_usd" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "released_at" TIMESTAMPTZ(6),

    CONSTRAINT "ai_reservations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ai_reservations_amounts" CHECK ("tokens" >= 0 AND "cost_micro_usd" >= 0)
);

ALTER TABLE "ai_reservations" ADD CONSTRAINT "ai_reservations_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "ai_reservations_organization_id_created_at_idx" ON "ai_reservations"("organization_id", "created_at");

ALTER TABLE "ai_reservations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_reservations" FORCE ROW LEVEL SECURITY;
CREATE POLICY "ai_reservations_tenant_isolation" ON "ai_reservations" FOR ALL TO "miclub_app"
    USING ("organization_id" = "app_current_organization_id"()) WITH CHECK ("organization_id" = "app_current_organization_id"());
CREATE POLICY "ai_reservations_owner_read" ON "ai_reservations" FOR SELECT TO CURRENT_USER USING (true);
-- El runtime reserva y libera: no puede achicar una reserva ni borrarla.
GRANT SELECT, INSERT ON "ai_reservations" TO "miclub_app";
GRANT UPDATE ("released_at") ON "ai_reservations" TO "miclub_app";
