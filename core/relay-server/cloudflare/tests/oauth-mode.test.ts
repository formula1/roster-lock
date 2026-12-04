import { describe, it, expect, afterEach, vi } from "vitest";
import { Hono } from "hono";
import { app as adminRouter, requireAuth } from "../src/version-1/router/admins";

// OAUTH_ISSUER switches the relay to delegated admin auth: the local
// /admin routes disappear and requireAuth asks the issuer's userinfo.
const ISSUER = "https://auth.example.test";
const env = { OAUTH_ISSUER: ISSUER, ENVIRONMENT: "production" };

function testApp() {
  const app = new Hono();
  app.route("/admin", adminRouter);
  app.get("/protected", requireAuth, (c) => c.json({ user: c.get("user" as never) }));
  return app;
}

function stubIssuer(roleByToken: Record<string, string>) {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === `${ISSUER}/.well-known/oauth-authorization-server`) {
      return Response.json({ issuer: ISSUER, userinfo_endpoint: `${ISSUER}/api/userinfo` });
    }
    const token = ((init?.headers as Record<string, string>).Authorization ?? "").slice(7);
    const role = roleByToken[token];
    if (!role) return Response.json({ error: "invalid_token" }, { status: 401 });
    return Response.json({ sub: `user-${token}`, role });
  });
}

afterEach(() => { vi.unstubAllGlobals(); });

describe("OAuth issuer mode", () => {
  it("404s every local admin route", async () => {
    const app = testApp();
    for (const [method, path] of [["POST", "/admin/login"], ["GET", "/admin/users"], ["GET", "/admin/me"]]) {
      const response = await app.request(path, { method }, env);
      expect(response.status, `${method} ${path}`).toBe(404);
    }
  });

  it("lets an issuer admin through with only their sub", async () => {
    stubIssuer({ "admin-tok": "admin" });
    const response = await testApp().request("/protected", {
      headers: { Authorization: "Bearer admin-tok" },
    }, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user: { sub: "user-admin-tok" } });
  });

  it("403s non-admins and 401s unknown tokens", async () => {
    stubIssuer({ "user-tok": "user" });
    const app = testApp();
    const user = await app.request("/protected", { headers: { Authorization: "Bearer user-tok" } }, env);
    expect(user.status).toBe(403);
    const unknown = await app.request("/protected", { headers: { Authorization: "Bearer other" } }, env);
    expect(unknown.status).toBe(401);
  });

  it("refuses an http issuer in production", async () => {
    const response = await testApp().request("/admin/login", { method: "POST" }, {
      ...env, OAUTH_ISSUER: "http://auth.example.test",
    });
    expect(response.status).toBe(500);
  });
});
