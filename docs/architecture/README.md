# docs/architecture

Documentación arquitectónica de MiClub SaaS orientada a la implementación.

**Vigente:** el resumen está al principio del [doc 05](../05-arquitectura.md). Destino **Azure**, hoy todo local con
Docker, login propio. No se usan Vercel, Render ni Supabase. Nada está desplegado.

- [ADR 0001 · Nube](adr/0001-nube-demo-y-produccion.md)
- [ADR 0002 · Autenticación propia](adr/0002-autenticacion.md) (implementado; figura «Propuesto» hasta que lo acepte el dueño)
- [Infraestructura](../../infra/README.md): compose local, modo demo, destino Azure y ambientes.
- [01 · Arquitectura del checkpoint 01](01-cloud-checkpoint-01.md): histórico, reemplazado por el ADR 0001.

En `adr/` va una decisión por archivo, con contexto, opciones y consecuencias (`0001-...md`).

Las decisiones de producto/negocio de alto nivel siguen viviendo en `docs/01…10`.
Acá van las decisiones técnicas más finas que surjan durante el desarrollo.