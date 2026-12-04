import { startOAuthServer, loginWithPKCE, RunningOAuthServer } from "@roster-lock/example-oauth-server";
import { RelayHarness } from "./harness.js";
import { ConformanceTestApi } from "./suite.js";
import { generateMachineDef, registerMatchmaker, createRoom } from "./full-protocol-client.js";

const CLIENT = { clientId: "relay-admin", redirectUri: "http://localhost:5173/oauth/callback" };
const ADMIN_API_KEY = "5e7d0c1a5e7d0c1a5e7d0c1a5e7d0c1a5e7d0c1a5e7d0c1a5e7d0c1a5e7d0c1a";

// The relay with OAUTH_ISSUER set, pointed at the example OAuth server.
// Tokens are obtained through the real code + PKCE flow, so this proves the
// relay accepts what an OAuth client actually ends up holding - not just a
// hand-made bearer string.
export function runRelayOAuthConformanceSuite(harness: RelayHarness, api: ConformanceTestApi) {
  const { describe, it, expect, beforeAll, afterAll } = api;

  describe("relay protocol conformance (OAuth issuer)", () => {
    let oauth: RunningOAuthServer;
    let baseUrl: string;

    const login = async (username: string) =>
      (await loginWithPKCE(oauth.issuer, { ...CLIENT, username })).accessToken;
    const listMatchmakers = (token?: string) => fetch(`${baseUrl}/api/v1/matchmaker`, {
      headers: token === undefined ? {} : { Authorization: `Bearer ${token}` },
    });

    beforeAll(async () => {
      oauth = await startOAuthServer({
        users: {
          admin: { role: "admin" },
          "second-admin": { role: "admin" },
          alice: { role: "user" },
          moderator: { role: "moderator" },
          mallory: { role: "banned", baseRole: "admin" },
        },
        clients: { [CLIENT.clientId]: { redirectUris: [CLIENT.redirectUri] } },
      });
      ({ baseUrl } = await harness.start({ auth: "oauth", oauthIssuer: oauth.issuer, adminApiKey: ADMIN_API_KEY }));
    }, 60_000);

    afterAll(async () => {
      await harness.stop();
      await oauth?.stop().catch(() => {});
    });

    it("has no local admin routes", async () => {
      for (const [method, path] of [["POST", "/admin/login"], ["GET", "/admin/users"], ["GET", "/admin/me"]]) {
        const res = await fetch(`${baseUrl}/api/v1${path}`, {
          method,
          headers: { "Content-Type": "application/json" },
          body: method === "POST" ? JSON.stringify({ username: "x", password: "y" }) : undefined,
        });
        expect(res.status, `${method} ${path}`).toBe(404);
      }
    });

    it("lets an issuer admin register a matchmaker that can then create rooms", async () => {
      const token = await login("admin");
      const keys = await registerMatchmaker(baseUrl, token, "oauth-conformance-matchmaker");

      const list = await listMatchmakers(token);
      expect(list.status).toBe(200);
      expect(JSON.stringify(await list.json())).toContain(keys.publicVerificationKey);

      const machines = [await generateMachineDef("machine-o1", "Machine O1")];
      expect(typeof await createRoom(baseUrl, keys, machines)).toBe("string");
    });

    it("403s accounts whose role isn't admin, including a banned admin", async () => {
      for (const username of ["alice", "moderator", "mallory"]) {
        const res = await listMatchmakers(await login(username));
        expect(res.status, username).toBe(403);
      }
    });

    it("accepts the admin API key on the matchmaker routes", async () => {
      expect((await listMatchmakers(ADMIN_API_KEY)).status).toBe(200);
    });

    it("401s a missing or unknown bearer token", async () => {
      expect((await listMatchmakers()).status).toBe(401);
      expect((await listMatchmakers("not-a-real-token")).status).toBe(401);
    });

    // Last: stops the issuer. A token the relay hasn't seen can't be served
    // from its cache, so it has to ask - and the outage must not look like
    // a bad token.
    it("503s when the issuer is unreachable", async () => {
      const token = await login("second-admin");
      await oauth.stop();
      expect((await listMatchmakers(token)).status).toBe(503);
      // The API key never asks the issuer.
      expect((await listMatchmakers(ADMIN_API_KEY)).status).toBe(200);
    });
  });
}
