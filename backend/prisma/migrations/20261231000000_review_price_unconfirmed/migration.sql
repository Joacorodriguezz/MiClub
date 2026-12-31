-- Un cobro aprobado sin fecha no conserva el precio: si había una suba en juego, alguien tiene que mirarlo.
ALTER TABLE "payment_reviews" DROP CONSTRAINT "payment_reviews_reason_check";
ALTER TABLE "payment_reviews" ADD CONSTRAINT "payment_reviews_reason_check"
    CHECK ("reason" IN ('ONLINE_EXCESS', 'TRANSFER_EXCESS', 'ADVANCE_SHORT', 'PARTIAL_REFUND', 'PRICE_UNCONFIRMED'));
