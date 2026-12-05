/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The OAuth issuer the relay trusts (its OAUTH_ISSUER). Unset: the relay's own admin accounts. */
  readonly VITE_OAUTH_ISSUER?: string;
  /** This client's id at the issuer. Default "relay-admin". */
  readonly VITE_OAUTH_CLIENT_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
