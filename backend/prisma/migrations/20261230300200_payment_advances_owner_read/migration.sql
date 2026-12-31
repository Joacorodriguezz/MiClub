-- Lectura del dueño en las tablas nuevas de adelantos (ver `owner_read_policies`): sin esto un backup lógico del
-- dueño no superusuario las sacaría vacías. Solo SELECT; no cambia nada para la aplicación ni para los socios.
CREATE POLICY "payment_advances_owner_read" ON "payment_advances" FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY "payment_advance_settlements_owner_read" ON "payment_advance_settlements" FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY "payment_advance_releases_owner_read" ON "payment_advance_releases" FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY "payment_reviews_owner_read" ON "payment_reviews" FOR SELECT TO CURRENT_USER USING (true);
