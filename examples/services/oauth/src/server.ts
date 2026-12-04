import { isValidVerifier, randomToken, s256Challenge } from "./pkce.js";

// A deliberately small OAuth 2.0 authorization server: just enough of the
// real protocol for clients and resource servers to be tested against it.
//
//   GET  /.well-known/oauth-authorization-server   RFC 8414 metadata
//   GET  /authorize                                 code flow + PKCE (S256 only)
//   POST /token                                     authorization_code grant
//   GET  /userinfo                                  { sub, preferred_username, role, base_role }
//
// There's no real login. /authorize signs in the user named by `login_hint`
// at once, or shows a page listing the configured users to pick from.
// Public clients only (no client secrets), exact redirect_uri matching, and
// single-use codes - the same rules a production server should enforce.
//
// Written against the Fetch API's Request/Response so it isn't tied to
// Node; node.ts adapts it to an http.Server.

export type OAuthUser = {
  role: string;
  /** The account's role when `role` is an overlay like "banned". */
  baseRole?: string;
};

export type OAuthClientRegistration = { redirectUris: string[] };

export type OAuthServerOptions = {
  issuer: string;
  /** Keyed by username, which is also the `sub`. */
  users: Record<string, OAuthUser>;
  clients: Record<string, OAuthClientRegistration>;
  codeTtlMs?: number;
  tokenTtlSeconds?: number;
  now?: () => number;
};

type PendingCode = {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  username: string;
  expires: number;
};

type IssuedToken = { username: string; clientId: string; expires: number };

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS, ...headers },
  });
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function createOAuthServer(options: OAuthServerOptions) {
  const issuer = options.issuer.replace(/\/+$/, "");
  const users = new Map(Object.entries(options.users).map(([name, user]) => [name, { ...user }]));
  const clients = options.clients;
  const codeTtlMs = options.codeTtlMs ?? 60_000;
  const tokenTtlSeconds = options.tokenTtlSeconds ?? 3600;
  const now = options.now ?? Date.now;

  const codes = new Map<string, PendingCode>();
  const tokens = new Map<string, IssuedToken>();

  const metadata = {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    userinfo_endpoint: `${issuer}/userinfo`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
  };

  function getClient(clientId: string | null): OAuthClientRegistration | undefined {
    if (!clientId || !Object.prototype.hasOwnProperty.call(clients, clientId)) return undefined;
    return clients[clientId];
  }

  async function authorize(url: URL): Promise<Response> {
    const params = url.searchParams;
    const clientId = params.get("client_id");
    const redirectUri = params.get("redirect_uri");
    const client = getClient(clientId);

    // RFC 6749 4.1.2.1: never redirect to an unverified redirect_uri.
    if (!client) return new Response("Unknown client_id", { status: 400 });
    if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
      return new Response("redirect_uri is not registered for this client", { status: 400 });
    }

    const state = params.get("state");
    const redirectWith = (values: Record<string, string>) => {
      const target = new URL(redirectUri);
      for (const [key, value] of Object.entries(values)) target.searchParams.set(key, value);
      if (state !== null) target.searchParams.set("state", state);
      target.searchParams.set("iss", issuer); // RFC 9207
      return new Response(null, { status: 302, headers: { Location: target.toString() } });
    };

    if (params.get("response_type") !== "code") {
      return redirectWith({ error: "unsupported_response_type" });
    }
    const codeChallenge = params.get("code_challenge");
    if (!codeChallenge || params.get("code_challenge_method") !== "S256") {
      return redirectWith({ error: "invalid_request", error_description: "PKCE with S256 is required" });
    }

    const loginHint = params.get("login_hint");
    if (loginHint === null) return userPicker(url);
    if (!users.has(loginHint)) return redirectWith({ error: "access_denied", error_description: "Unknown user" });

    const code = randomToken();
    codes.set(code, {
      clientId: clientId!, redirectUri, codeChallenge, username: loginHint, expires: now() + codeTtlMs,
    });
    return redirectWith({ code });
  }

  function userPicker(url: URL): Response {
    const links = [...users.entries()].map(([name, user]) => {
      const pick = new URL(url);
      pick.searchParams.set("login_hint", name);
      return `<li><a href="${escapeHtml(pick.toString())}">${escapeHtml(name)}</a> (${escapeHtml(user.role)})</li>`;
    }).join("");
    const html = `<!doctype html><meta charset="utf-8"><title>Sign in</title>` +
      `<h1>Sign in as</h1><p>Example OAuth server - no passwords.</p><ul>${links}</ul>`;
    return new Response(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
  }

  async function token(request: Request): Promise<Response> {
    const type = request.headers.get("Content-Type") ?? "";
    if (!type.startsWith("application/x-www-form-urlencoded")) {
      return json(400, { error: "invalid_request", error_description: "Expected a form-encoded body" });
    }
    const form = new URLSearchParams(await request.text());
    if (form.get("grant_type") !== "authorization_code") return json(400, { error: "unsupported_grant_type" });

    const clientId = form.get("client_id");
    if (!getClient(clientId)) return json(401, { error: "invalid_client" });

    const code = form.get("code");
    const verifier = form.get("code_verifier");
    if (!code || !verifier) return json(400, { error: "invalid_request" });

    // Single use: removed before any check, so a failed attempt burns it too.
    const pending = codes.get(code);
    codes.delete(code);
    if (
      !pending
      || pending.expires <= now()
      || pending.clientId !== clientId
      || pending.redirectUri !== form.get("redirect_uri")
      || !isValidVerifier(verifier)
      || await s256Challenge(verifier) !== pending.codeChallenge
    ) {
      return json(400, { error: "invalid_grant" });
    }

    const accessToken = randomToken();
    tokens.set(accessToken, {
      username: pending.username, clientId: pending.clientId, expires: now() + tokenTtlSeconds * 1000,
    });
    return json(200, { access_token: accessToken, token_type: "Bearer", expires_in: tokenTtlSeconds });
  }

  function userinfo(request: Request): Response {
    const invalid = () => json(401, { error: "invalid_token" }, { "WWW-Authenticate": 'Bearer error="invalid_token"' });
    const header = request.headers.get("Authorization");
    if (!header?.startsWith("Bearer ")) {
      return json(401, { error: "invalid_request" }, { "WWW-Authenticate": "Bearer" });
    }
    const issued = tokens.get(header.slice(7));
    if (!issued || issued.expires <= now()) return invalid();
    const user = users.get(issued.username);
    if (!user) return invalid();
    return json(200, {
      sub: issued.username,
      preferred_username: issued.username,
      role: user.role,
      base_role: user.baseRole ?? user.role,
    });
  }

  async function fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });

    switch (`${request.method} ${url.pathname}`) {
      case "GET /.well-known/oauth-authorization-server": return json(200, metadata);
      case "GET /authorize": return authorize(url);
      case "POST /token": return token(request);
      case "GET /userinfo":
      case "POST /userinfo": return userinfo(request);
      default: return json(404, { error: "not_found" });
    }
  }

  return {
    issuer,
    metadata,
    fetch,
    /** Takes effect on the next userinfo call - already-issued tokens follow the user. */
    setRole(username: string, role: string, baseRole?: string) {
      const user = users.get(username);
      if (!user) throw new Error(`Unknown user: ${username}`);
      user.role = role;
      user.baseRole = baseRole;
    },
    /** Invalidates every token issued to `username`. */
    revoke(username: string) {
      for (const [value, issued] of tokens) if (issued.username === username) tokens.delete(value);
    },
  };
}

export type OAuthServer = ReturnType<typeof createOAuthServer>;
