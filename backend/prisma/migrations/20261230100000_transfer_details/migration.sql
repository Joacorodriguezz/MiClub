-- Datos para que los socios transfieran por fuera de la app: alias, CBU o CVU, titular y una aclaración.
-- Una fila por club. Aditiva. Que solo el dueño la cambie lo exige la API; el cambio queda en la auditoría.
CREATE TABLE "transfer_details" (
    "organization_id" UUID NOT NULL,
    "alias" TEXT,
    "cbu" TEXT,
    "holder" TEXT,
    "notes" TEXT,
    "updated_by_user_id" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transfer_details_pkey" PRIMARY KEY ("organization_id"),
    CONSTRAINT "transfer_details_alias_check" CHECK ("alias" ~ '^[A-Za-z0-9.-]{6,20}$'),
    CONSTRAINT "transfer_details_cbu_check" CHECK ("cbu" ~ '^[0-9]{22}$'),
    -- Sin alias ni CBU no hay a dónde transferir: queda todo vacío. Con alguno, el titular es obligatorio.
    CONSTRAINT "transfer_details_complete_check" CHECK (
        CASE WHEN "alias" IS NULL AND "cbu" IS NULL THEN "holder" IS NULL AND "notes" IS NULL ELSE "holder" IS NOT NULL END)
);

ALTER TABLE "transfer_details" ADD CONSTRAINT "transfer_details_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "transfer_details" ADD CONSTRAINT "transfer_details_updated_by_user_id_fkey"
    FOREIGN KEY ("updated_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "transfer_details" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "transfer_details" FORCE ROW LEVEL SECURITY;
CREATE POLICY "transfer_details_tenant_isolation" ON "transfer_details" FOR ALL TO miclub_app
    USING (organization_id = app_current_organization_id()) WITH CHECK (organization_id = app_current_organization_id());
-- Sin DELETE: quitar los datos es dejarlos vacíos. El rol del socio no lee la tabla: se los da la API.
GRANT SELECT, INSERT, UPDATE ON "transfer_details" TO "miclub_app";
