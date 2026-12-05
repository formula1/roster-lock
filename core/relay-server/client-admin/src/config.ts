// What createRelayAdmin was called with. Module-level rather than context:
// the API helpers (globals/api) build URLs in plain functions. One relay
// admin per page - each host mounts it once.

export type RelayAdminMode = "oauth" | "local";

export interface RelayAdminOptions {
  /** The relay's API, e.g. https://relay.roster-lock.com/api/v1. */
  apiUrl: string;
  /** Where the host mounts the routes, e.g. "/relay" ("" for the root). */
  basePath: string;
  /** The signed-in admin's bearer token (a hook). */
  useToken(): string | null;
  /**
   * "oauth": the relay delegates admin auth to an OAuth issuer (OAUTH_ISSUER)
   * and only the matchmaker pages exist. "local": the relay's own admin
   * accounts - adds the Users and "Your account" pages.
   */
  mode: RelayAdminMode;
}

let options: RelayAdminOptions | null = null;

export function configure(next: RelayAdminOptions): void {
  options = next;
}

export function relayOptions(): RelayAdminOptions {
  if (!options) throw new Error("createRelayAdmin hasn't been called");
  return options;
}

/** The API base as a URL object (the API helpers append to its pathname). */
export function apiUrl(): URL {
  return new URL(relayOptions().apiUrl.replace(/\/+$/, ""), window.location.origin);
}

/** A path inside the module: relayPath("/matchmakers") -> "/relay/matchmakers". */
export function relayPath(path: string): string {
  return `${relayOptions().basePath.replace(/\/+$/, "")}${path}`;
}
