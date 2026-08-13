/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/**
 * This build's version, injected by vite.config.ts from package.json so there is
 * exactly one place a release number is written down.
 */
declare const __APP_VERSION__: string;
