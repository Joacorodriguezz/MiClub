/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** DSN público de Sentry. Vacío o con placeholder: el SDK no arranca. */
  readonly VITE_SENTRY_DSN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
