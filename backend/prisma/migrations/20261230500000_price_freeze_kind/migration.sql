-- Solo el valor nuevo: Postgres no deja usarlo en la misma transacción en la que se agrega.
ALTER TYPE "adjustment_kind" ADD VALUE IF NOT EXISTS 'PRICE_FREEZE';
