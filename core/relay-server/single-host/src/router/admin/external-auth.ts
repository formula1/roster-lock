// Admin auth delegated to an OAuth 2.0 authorization server, used instead
// of the local username/password admins when OAUTH_ISSUER is set.
//
// The caller's bearer token is forwarded unchanged to the issuer's
// userinfo endpoint (found through RFC 8414 metadata); the relay never
// verifies tokens itself, so it holds no signing secret. Only
// `role === "admin"` is let through - the issuer reports a banned account's
// effective role as "banned".
//
// Kept identical to cloudflare/src/version-1/router/admins/external-auth.ts.

export type ExternalAdminVerdict =
  | { ok: true; sub: string }
  | { ok: false; status: 401 | 403 | 503; error: string };

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export type ExternalAdminCheckOptions = {
  fetch?: Fetch;
  /** How long a userinfo answer (allowed or denied) is reused. */
  ttlMs?: number;
  /** Cache entries kept before the oldest are dropped. */
  maxEntries?: number;
  now?: () => number;
};

const METADATA_PATH = "/.well-known/oauth-authorization-server";

// Throws unless `issuer` is an absolute http(s) URL; production also
// requires https. Returns it without a trailing slash.
export function checkIssuer(issuer: string, { production }: { production: boolean }): string {
  let url: URL;
  try {
    url = new URL(issuer);
  } catch {
    throw new Error(`Invalid OAUTH_ISSUER: "${issuer}" is not a URL`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`Invalid OAUTH_ISSUER: "${issuer}" must be http(s)`);
  }
  if (production && url.protocol !== "https:") {
    throw new Error(`Invalid OAUTH_ISSUER: "${issuer}" must be https in production`);
  }
  return issuer.replace(/\/+$/, "");
}

// RFC 8414 section 3: the well-known segment goes between the host and any
// path component of the issuer.
function metadataUrl(issuer: string): string {
  const url = new URL(issuer);
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${METADATA_PATH}${path}`;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function createExternalAdminCheck(options: ExternalAdminCheckOptions = {}) {
  const doFetch: Fetch = options.fetch ?? ((input, init) => fetch(input, init));
  const ttlMs = options.ttlMs ?? 30_000;
  const maxEntries = options.maxEntries ?? 1000;
  const now = options.now ?? Date.now;

  // issuer -> userinfo endpoint. Only successful lookups are kept.
  const endpoints = new Map<string, string>();
  // sha256(issuer + token) -> verdict. Map keeps insertion order, so the
  // first key is the oldest.
  const verdicts = new Map<string, { verdict: ExternalAdminVerdict; expires: number }>();

  async function userinfoEndpoint(issuer: string): Promise<string> {
    const known = endpoints.get(issuer);
    if (known) return known;
    const response = await doFetch(metadataUrl(issuer), { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`OAuth metadata request failed: ${response.status}`);
    const metadata = await response.json() as { userinfo_endpoint?: unknown };
    if (typeof metadata.userinfo_endpoint !== "string") {
      throw new Error("OAuth metadata has no userinfo_endpoint");
    }
    endpoints.set(issuer, metadata.userinfo_endpoint);
    return metadata.userinfo_endpoint;
  }

  function remember(key: string, verdict: ExternalAdminVerdict) {
    verdicts.delete(key);
    verdicts.set(key, { verdict, expires: now() + ttlMs });
    while (verdicts.size > maxEntries) {
      verdicts.delete(verdicts.keys().next().value!);
    }
  }

  return async function checkExternalAdmin(
    issuer: string, authorization: string | undefined,
  ): Promise<ExternalAdminVerdict> {
    if (!authorization?.startsWith("Bearer ") || authorization.length <= 7) {
      return { ok: false, status: 401, error: "Missing or invalid Authorization header" };
    }

    const key = await sha256Hex(`${issuer}\n${authorization}`);
    const cached = verdicts.get(key);
    if (cached && cached.expires > now()) return cached.verdict;

    let response: Response;
    try {
      response = await doFetch(await userinfoEndpoint(issuer), {
        headers: { Authorization: authorization, Accept: "application/json" },
      });
    } catch {
      return { ok: false, status: 503, error: "Authorization server unavailable" };
    }

    let verdict: ExternalAdminVerdict;
    if (response.status === 401) {
      verdict = { ok: false, status: 401, error: "Invalid or expired token" };
    } else if (!response.ok) {
      return { ok: false, status: 503, error: "Authorization server unavailable" };
    } else {
      const info = await response.json().catch(() => null) as { sub?: unknown; role?: unknown } | null;
      if (!info || typeof info.sub !== "string") {
        return { ok: false, status: 503, error: "Authorization server returned invalid userinfo" };
      }
      verdict = info.role === "admin"
        ? { ok: true, sub: info.sub }
        : { ok: false, status: 403, error: "Admin access required" };
    }

    remember(key, verdict);
    return verdict;
  };
}

export const checkExternalAdmin = createExternalAdminCheck();
