# psql + los dos scripts de roles. Construir desde la raíz del repo:
#   docker build -f infra/azure/db/Dockerfile .
FROM postgres:16
# Autoridades certificadoras para verificar el certificado del servidor (sslrootcert=system).
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY infra/azure/db/admin.sql /sql/admin.sql
COPY backend/scripts/db-roles.sql /sql/db-roles.sql
COPY infra/azure/db/limits.sql /sql/limits.sql
