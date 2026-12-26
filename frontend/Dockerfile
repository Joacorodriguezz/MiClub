# Frontend de MiClub: build de Vite servido por nginx (con fallback a index.html para el router).
# La web llama a la API por su propio origen (`/api`): nginx reenvía a API_UPSTREAM_URL al arrancar el contenedor.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:1.27-alpine
# La imagen reemplaza solo estas variables en la plantilla (el resto de los signos peso son de nginx).
COPY nginx.conf /etc/nginx/templates/default.conf.template
ENV NGINX_ENVSUBST_FILTER="^API_UPSTREAM_URL$"
# API a la que se reenvía `/api`. Para otro ambiente: `-e API_UPSTREAM_URL=https://api.ejemplo`.
ENV API_UPSTREAM_URL="http://api:3000"
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
