import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startOAuthServer, RunningOAuthServer, loginWithPKCE, s256Challenge, randomToken } from "../src/index.js";

const CLIENT = { clientId: "relay-admin", redirectUri: "http://localhost:5173/oauth/callback" };

let server: RunningOAuthServer;

beforeAll(async () => {
  server = await startOAuthServer({
    users: { admin: { role: "admin" }, alice: { role: "user" }, mallory: { role: "banned", baseRole: "user" } },
    clients: { "relay-admin": { redirectUris: [CLIENT.redirectUri] } },
  });
});
afterAll(async () => { await server.stop(); });

async function userinfo(token: string) {
  return fetch(`${server.issuer}/userinfo`, { headers: { Authorization: `Bearer ${token}` } });
}

function authorizeUrl(overrides: Record<string, string | null> = {}) {
  const params: Record<string, string | null> = {
    response_type: "code",
    client_id: CLIENT.clientId,
    redirect_uri: CLIENT.redirectUri,
    state: "s1",
    code_challenge: "x".repeat(43),
    code_challenge_method: "S256",
    login_hint: "admin",
    ...overrides,
  };
  const url = new URL(`${server.issuer}/authorize`);
  for (const [key, value] of Object.entries(params)) if (value !== null) url.searchParams.set(key, value);
  return url;
}

// Runs /authorize by hand so the code and verifier can be misused.
async function getCode(username = "admin") {
  const verifier = randomToken();
  const res = await fetch(authorizeUrl({ code_challenge: await s256Challenge(verifier), login_hint: username }), { redirect: "manual" });
  const code = new URL(res.headers.get("Location")!).searchParams.get("code")!;
  return { code, verifier };
}

async function exchange(fields: Record<string, string>) {
  return fetch(`${server.issuer}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", client_id: CLIENT.clientId, redirect_uri: CLIENT.redirectUri, ...fields }),
  });
}

describe("example OAuth server", () => {
  it("publishes RFC 8414 metadata", async () => {
    const res = await fetch(`${server.issuer}/.well-known/oauth-authorization-server`);
    expect(await res.json()).toMatchObject({
      issuer: server.issuer,
      token_endpoint: `${server.issuer}/token`,
      userinfo_endpoint: `${server.issuer}/userinfo`,
      code_challenge_methods_supported: ["S256"],
    });
  });

  it("signs in with code + PKCE and reports the role through userinfo", async () => {
    const { accessToken } = await loginWithPKCE(server.issuer, { ...CLIENT, username: "admin" });
    const res = await userinfo(accessToken);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sub: "admin", preferred_username: "admin", role: "admin", base_role: "admin" });

    const banned = await loginWithPKCE(server.issuer, { ...CLIENT, username: "mallory" });
    expect(await (await userinfo(banned.accessToken)).json()).toMatchObject({ role: "banned", base_role: "user" });
  });

  it("refuses to redirect to an unknown client or unregistered redirect_uri", async () => {
    const cases: Record<string, string>[] = [{ client_id: "nope" }, { redirect_uri: "http://localhost:5173/elsewhere" }];
    for (const overrides of cases) {
      const res = await fetch(authorizeUrl(overrides), { redirect: "manual" });
      expect(res.status).toBe(400);
      expect(res.headers.get("Location")).toBeNull();
    }
  });

  it("requires PKCE S256 and response_type=code", async () => {
    for (const [overrides, error] of [
      [{ code_challenge: null }, "invalid_request"],
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ response_type: "token" }, "unsupported_response_type"],
    ] as const) {
      const res = await fetch(authorizeUrl(overrides), { redirect: "manual" });
      const location = new URL(res.headers.get("Location")!);
      expect(location.searchParams.get("error")).toBe(error);
      expect(location.searchParams.get("state")).toBe("s1");
    }
  });

  it("shows a user picker without login_hint", async () => {
    const res = await fetch(authorizeUrl({ login_hint: null }));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("login_hint=alice");
  });

  it("rejects a wrong verifier and burns the code", async () => {
    const { code, verifier } = await getCode();
    expect((await exchange({ code, code_verifier: randomToken() })).status).toBe(400);
    const retry = await exchange({ code, code_verifier: verifier });
    expect(retry.status).toBe(400);
    expect(await retry.json()).toEqual({ error: "invalid_grant" });
  });

  it("only accepts a code once", async () => {
    const { code, verifier } = await getCode();
    expect((await exchange({ code, code_verifier: verifier })).status).toBe(200);
    expect((await exchange({ code, code_verifier: verifier })).status).toBe(400);
  });

  it("rejects a code redeemed with a different redirect_uri", async () => {
    const { code, verifier } = await getCode();
    expect((await exchange({ code, code_verifier: verifier, redirect_uri: "http://localhost:5173/other" })).status).toBe(400);
  });

  it("follows role changes and revocation on existing tokens", async () => {
    const { accessToken } = await loginWithPKCE(server.issuer, { ...CLIENT, username: "alice" });
    expect(await (await userinfo(accessToken)).json()).toMatchObject({ role: "user" });
    server.setRole("alice", "admin");
    expect(await (await userinfo(accessToken)).json()).toMatchObject({ role: "admin" });
    server.revoke("alice");
    expect((await userinfo(accessToken)).status).toBe(401);
    server.setRole("alice", "user");
  });

  it("401s userinfo without a valid bearer token", async () => {
    expect((await fetch(`${server.issuer}/userinfo`)).status).toBe(401);
    expect((await userinfo("not-a-token")).status).toBe(401);
  });
});
