# API de MiClub. Sirve en cualquier plataforma de contenedores (Azure Container Apps,
# Cloud Run). La misma imagen corre los trabajos programados: `node dist/jobs.js`.
#
# Etapas:
#   build  compila con todas las dependencias.
#   tools  build + CLI de Prisma: lo usa el compose local para aplicar las migraciones.
#   (final) solo producción: es la que se publica (la última etapa es la de por defecto).
FROM node:22-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY prisma ./prisma
COPY prisma.config.ts tsconfig.json ./
COPY src ./src
RUN npm run build

FROM build AS tools
CMD ["npx", "prisma", "migrate", "deploy"]

FROM build AS prod-deps
RUN npm prune --omit=dev

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY package.json ./
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
