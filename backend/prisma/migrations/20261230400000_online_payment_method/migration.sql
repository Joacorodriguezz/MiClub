-- Cobros desde la app con un proveedor que no es Mercado Pago (ADR 0003). Los de Mercado Pago
-- siguen como MERCADO_PAGO. Va en su propia migración: un valor nuevo de un enum recién se puede
-- usar después de confirmar la transacción que lo agregó.
ALTER TYPE "payment_method" ADD VALUE IF NOT EXISTS 'ONLINE';
