-- Lo que no se llegó a reservar porque nadie pudo heredar un adelanto se acumula aparte: no pisa el motivo ni el
-- importe que la revisión ya tenía pendientes.
ALTER TABLE "payment_reviews" ADD COLUMN "lost_cents" BIGINT NOT NULL DEFAULT 0;
