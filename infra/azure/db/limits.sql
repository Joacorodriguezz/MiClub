-- Límite de conexiones por rol, solo para la nube (el compose local no lo aplica). Se corre con
-- miclub_owner después de db-roles.sql. B1ms admite 35 conexiones de usuario:
--
--   miclub_runtime 22  = 2 copias de la API (6 + 2 cada una) + trabajos (2) + datos de demo (4)
--   miclub_auth     9  = 2 copias de la API (3 cada una) + trabajos (1) + datos de demo (2)
--   miclub_owner    3  (admin.sql)          queda 1 libre para el administrador
--
-- Un rol que se desboca (o alguien que adivine su clave) no puede dejar afuera a los demás.
\set ON_ERROR_STOP on
ALTER ROLE miclub_runtime CONNECTION LIMIT 22;
ALTER ROLE miclub_auth CONNECTION LIMIT 9;
