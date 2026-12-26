import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

/**
 * La web y la API comparten origen: el navegador llama a `/api/...` y el servidor de Vite
 * (acá) o nginx (en el contenedor) lo reenvían a la API. Por eso la sesión puede ser una
 * cookie `HttpOnly` + `SameSite=Lax` y no hace falta CORS. `API_PROXY_TARGET` apunta a la
 * API del backend (por defecto, `npm run dev` del backend en el puerto 3000).
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [react()],
    server: {
      port: 5173,
      proxy: {
        '/api': { target: env.API_PROXY_TARGET || 'http://localhost:3000', xfwd: true },
      },
    },
  };
});
