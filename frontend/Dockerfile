# Frontend de MiClub: build de Vite servido por nginx (con fallback a index.html para el router).
# La web llama a la API por su propio origen (`/api`): nginx reenvía a API_UPSTREAM_URL al arrancar el contenedor.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# DSN público de Sentry (opcional): Vite lo incrusta en el bundle. Vacío: Sentry apagado.
ARG VITE_SENTRY_DSN=""
ENV VITE_SENTRY_DSN=$VITE_SENTRY_DSN
RUN npm run build

FROM nginx:1.27-alpine
ARG VITE_SENTRY_DSN=""
# El mismo DSN deja a nginx abrirle la CSP `connect-src` a su host (csp-from-dsn.envsh).
ENV SENTRY_DSN=$VITE_SENTRY_DSN
COPY --chmod=0755 csp-from-dsn.envsh /docker-entrypoint.d/15-csp-from-dsn.envsh
# La imagen reemplaza solo estas variables en la plantilla (el resto de los signos peso son de nginx).
COPY nginx.conf /etc/nginx/templates/default.conf.template
ENV NGINX_ENVSUBST_FILTER="^(API_UPSTREAM_URL|CSP_CONNECT_EXTRA)$"
# API a la que se reenvía `/api`. Para otro ambiente: `-e API_UPSTREAM_URL=https://api.ejemplo`.
ENV API_UPSTREAM_URL="http://api:3000"
# Hosts extra que el navegador puede contactar (CSP `connect-src`), separados por espacio. Ver infra/README.md.
ENV CSP_CONNECT_EXTRA=""
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
