# psql + los dos scripts de roles. Construir desde la raíz del repo:
#   docker build -f infra/azure/db/Dockerfile .
FROM postgres:16
COPY infra/azure/db/admin.sql /sql/admin.sql
COPY backend/scripts/db-roles.sql /sql/db-roles.sql
