-- El dueño puede dejar de recibir los avisos ajenos a MiClub de una cuenta que ya no usa (ADR 0003).
-- Null: abierta. Solo agrega una columna: es segura sobre una base con datos.
ALTER TABLE "payment_retired_accounts" ADD COLUMN "closed_at" TIMESTAMPTZ(6);
