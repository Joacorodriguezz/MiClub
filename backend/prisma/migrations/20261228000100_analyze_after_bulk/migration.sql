-- Estadísticas del planificador después de una carga masiva.
--
-- Después de una importación, de una emisión masiva o del seed, las tablas grandes no tienen
-- estadísticas hasta que corre el autovacuum (~1 min o más). Sin ellas el planificador estima
-- 1 fila en todo y elige planes que con 5.000 socios tardan minutos (consulta de deudores).
-- La API corre ANALYZE al terminar esas cargas.
--
-- El rol de runtime no es dueño de las tablas y no puede correr ANALYZE: lo hace esta función
-- SECURITY DEFINER, con una lista FIJA de tablas (sin SQL dinámico ni argumentos). No lee ni
-- escribe datos; si falla, avisa y sigue: nunca rompe la operación de negocio que la llamó.
CREATE FUNCTION "app_analyze_after_bulk"() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    ANALYZE "people", "accounts", "enrollments", "scholarships", "category_equivalences", "billing_periods",
            "charges", "charge_adjustments", "payments", "payment_allocations", "payment_reversals";
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'app_analyze_after_bulk: %', SQLERRM;
END
$$;

REVOKE ALL ON FUNCTION "app_analyze_after_bulk"() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "app_analyze_after_bulk"() TO "miclub_app";
