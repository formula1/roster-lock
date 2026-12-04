import { randomToken, s256Challenge } from "./pkce.js";

// A complete authorization code + PKCE sign-in, done headlessly: discover
// the endpoints, call /authorize with a login_hint (any server that, like the
// example one, answers that with an immediate redirect), check `state`, and
// trade the code for an access token. Test-side only - a browser client does
// the same steps with a real redirect in between.

export type LoginWithPKCEOptions = {
  clientId: string;
  redirectUri: string;
  username: string;
  fetch?: typeof fetch;
};

export type AuthorizationServerMetadata = {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
};

export async function discover(issuer: string, doFetch: typeof fetch = fetch): Promise<AuthorizationServerMetadata> {
  const url = new URL(issuer);
  const path = url.pathname.replace(/\/+$/, "");
  const res = await doFetch(`${url.origin}/.well-known/oauth-authorization-server${path}`);
  if (!res.ok) throw new Error(`Metadata request failed: ${res.status}`);
  return await res.json() as AuthorizationServerMetadata;
}

export async function loginWithPKCE(
  issuer: string, options: LoginWithPKCEOptions,
): Promise<{ accessToken: string; expiresIn: number }> {
  const doFetch = options.fetch ?? fetch;
  const metadata = await discover(issuer, doFetch);

  const verifier = randomToken();
  const state = randomToken(16);
  const authorizeUrl = new URL(metadata.authorization_endpoint);
  authorizeUrl.search = new URLSearchParams({
    response_type: "code",
    client_id: options.clientId,
    redirect_uri: options.redirectUri,
    state,
    code_challenge: await s256Challenge(verifier),
    code_challenge_method: "S256",
    login_hint: options.username,
  }).toString();

  const authorizeRes = await doFetch(authorizeUrl, { redirect: "manual" });
  const location = authorizeRes.headers.get("Location");
  if (authorizeRes.status !== 302 || !location) {
    throw new Error(`Authorize did not redirect: ${authorizeRes.status} ${await authorizeRes.text()}`);
  }
  const callback = new URL(location);
  if (callback.searchParams.get("state") !== state) throw new Error("state mismatch");
  const error = callback.searchParams.get("error");
  if (error) throw new Error(`Authorize failed: ${error}`);
  const code = callback.searchParams.get("code");
  if (!code) throw new Error("Authorize redirect had no code");

  const tokenRes = await doFetch(metadata.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: options.redirectUri,
      client_id: options.clientId,
      code_verifier: verifier,
    }),
  });
  if (!tokenRes.ok) throw new Error(`Token request failed: ${tokenRes.status} ${await tokenRes.text()}`);
  const body = await tokenRes.json() as { access_token: string; expires_in: number };
  return { accessToken: body.access_token, expiresIn: body.expires_in };
}
