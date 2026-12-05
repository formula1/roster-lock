// Signing the standalone relay admin in through an OAuth 2.0 issuer - the
// one the relay itself trusts (its OAUTH_ISSUER): authorization code + PKCE
// (S256), public client, full-page redirect. The relay then accepts the
// access token for accounts the issuer's userinfo reports as role "admin".
//
// Reference flow: examples/services/oauth's loginWithPKCE.

export const CALLBACK_PATH = "/oauth/callback";
const PENDING_KEY = "relay-admin:oauth-pending";

export interface OAuthConfig { issuer: string, clientId: string }

interface Metadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint: string;
}

interface Pending { state: string, verifier: string, returnTo: string }

export interface OAuthSession { token: string, expiresAt: number, name: string, role: string }

const trim = (url: string) => url.replace(/\/+$/, "");

async function metadata(issuer: string): Promise<Metadata> {
  const response = await fetch(`${trim(issuer)}/.well-known/oauth-authorization-server`);
  if (!response.ok) throw new Error(`Couldn't reach the sign-in service (${response.status})`);
  return await response.json() as Metadata;
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const randomString = () => base64Url(crypto.getRandomValues(new Uint8Array(32)));

async function challengeFor(verifier: string): Promise<string> {
  return base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

const callbackUrl = () => `${window.location.origin}${CALLBACK_PATH}`;

/** Sends the browser to the issuer's sign-in; it comes back to CALLBACK_PATH. */
export async function startLogin(config: OAuthConfig, returnTo: string): Promise<void> {
  const meta = await metadata(config.issuer);
  const pending: Pending = { state: randomString(), verifier: randomString(), returnTo };
  sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));
  const url = new URL(meta.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: config.clientId,
    redirect_uri: callbackUrl(),
    state: pending.state,
    code_challenge: await challengeFor(pending.verifier),
    code_challenge_method: "S256",
  }).toString();
  window.location.assign(url.toString());
}

/**
 * Finishes a sign-in on the callback page: checks the state (CSRF) and the
 * issuer (RFC 9207 mix-up) before using the code, redeems it, and asks
 * userinfo who signed in. The pending sign-in is single-use.
 */
export async function finishLogin(config: OAuthConfig, search: string): Promise<{ session: OAuthSession, returnTo: string }> {
  const params = new URLSearchParams(search);
  const raw = sessionStorage.getItem(PENDING_KEY);
  sessionStorage.removeItem(PENDING_KEY);
  const pending = raw ? JSON.parse(raw) as Pending : null;
  if (!pending) throw new Error("That sign-in expired - please try again.");
  if (params.get("state") !== pending.state) throw new Error("That sign-in didn't match the one this tab started.");
  const error = params.get("error_description") ?? params.get("error");
  if (error) throw new Error(error);

  const meta = await metadata(config.issuer);
  const iss = params.get("iss");
  if (iss !== null && trim(iss) !== trim(meta.issuer)) throw new Error("That sign-in came from a different issuer.");
  const code = params.get("code");
  if (!code) throw new Error("The sign-in didn't return a code.");

  const tokenResponse = await fetch(meta.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: callbackUrl(),
      client_id: config.clientId,
      code_verifier: pending.verifier,
    }),
  });
  if (!tokenResponse.ok) throw new Error(`The sign-in couldn't be completed (${tokenResponse.status})`);
  const token = await tokenResponse.json() as { access_token: string, expires_in?: number };

  const infoResponse = await fetch(meta.userinfo_endpoint, { headers: { Authorization: `Bearer ${token.access_token}` } });
  if (!infoResponse.ok) throw new Error(`Couldn't read the signed-in account (${infoResponse.status})`);
  const info = await infoResponse.json() as { preferred_username?: string, name?: string, sub: string, role?: string };

  return {
    returnTo: pending.returnTo,
    session: {
      token: token.access_token,
      expiresAt: Date.now() + (token.expires_in ?? 3600) * 1000,
      name: info.preferred_username ?? info.name ?? info.sub,
      role: info.role ?? "",
    },
  };
}
