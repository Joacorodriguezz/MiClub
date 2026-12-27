-- El dueño de la base lee la tabla para copias y tareas de mantenimiento. Con RLS forzada y sin
-- BYPASSRLS no vería ninguna fila. Solo lectura: los roles de la aplicación siguen con su política por club.
CREATE POLICY "transfer_details_owner_read" ON "transfer_details" FOR SELECT TO CURRENT_USER USING (true);
