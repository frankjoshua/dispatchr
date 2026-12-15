/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** rostr's URL. Unset: same-origin /v1 requests, proxied by Vite only in development. */
  readonly VITE_ROSTR_URL?: string;
}
