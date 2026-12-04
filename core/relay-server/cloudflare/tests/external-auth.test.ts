import { describe, it, expect, beforeEach } from "vitest";
import { checkIssuer, createExternalAdminCheck } from "../src/version-1/router/admins/external-auth";

const ISSUER = "https://auth.example.test";
const METADATA = "https://auth.example.test/.well-known/oauth-authorization-server";
const USERINFO = "https://auth.example.test/api/userinfo";

type Call = { url: string, authorization?: string };

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

// userinfo answers per bearer token; anything else is a 401.
function fakeIssuer(users: Record<string, { sub: string, role: string } | "down">) {
  const calls: Call[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    const authorization = (init?.headers as Record<string, string> | undefined)?.Authorization;
    calls.push({ url, authorization });
    if (url === METADATA) return json(200, { issuer: ISSUER, userinfo_endpoint: USERINFO });
    if (url !== USERINFO) return json(404, {});
    const user = users[authorization?.slice(7) ?? ""];
    if (user === "down") throw new Error("connection refused");
    if (!user) return json(401, { error: "invalid_token" });
    return json(200, { ...user, preferred_username: user.sub });
  };
  return { fetch, calls };
}

describe("checkExternalAdmin", () => {
  let clock: number;
  const now = () => clock;
  beforeEach(() => { clock = 1_000_000; });

  it("allows role admin and forwards the bearer token unchanged", async () => {
    const issuer = fakeIssuer({ "admin-token": { sub: "u1", role: "admin" } });
    const check = createExternalAdminCheck({ fetch: issuer.fetch, now });
    expect(await check(ISSUER, "Bearer admin-token")).toEqual({ ok: true, sub: "u1" });
    expect(issuer.calls).toEqual([
      { url: METADATA, authorization: undefined },
      { url: USERINFO, authorization: "Bearer admin-token" },
    ]);
  });

  it("rejects other roles, including banned, with 403", async () => {
    const issuer = fakeIssuer({
      user: { sub: "u2", role: "user" },
      moderator: { sub: "u3", role: "moderator" },
      banned: { sub: "u4", role: "banned" },
    });
    const check = createExternalAdminCheck({ fetch: issuer.fetch, now });
    for (const token of ["user", "moderator", "banned"]) {
      expect(await check(ISSUER, `Bearer ${token}`)).toMatchObject({ ok: false, status: 403 });
    }
  });

  it("returns 401 for a missing header or a token the issuer rejects", async () => {
    const issuer = fakeIssuer({});
    const check = createExternalAdminCheck({ fetch: issuer.fetch, now });
    expect(await check(ISSUER, undefined)).toMatchObject({ ok: false, status: 401 });
    expect(await check(ISSUER, "Basic abc")).toMatchObject({ ok: false, status: 401 });
    expect(issuer.calls).toHaveLength(0);
    expect(await check(ISSUER, "Bearer nope")).toMatchObject({ ok: false, status: 401 });
  });

  it("returns 503 when the issuer is unreachable and doesn't cache it", async () => {
    const users: Record<string, { sub: string, role: string } | "down"> = { t: "down" };
    const issuer = fakeIssuer(users);
    const check = createExternalAdminCheck({ fetch: issuer.fetch, now });
    expect(await check(ISSUER, "Bearer t")).toMatchObject({ ok: false, status: 503 });
    users.t = { sub: "u1", role: "admin" };
    expect(await check(ISSUER, "Bearer t")).toEqual({ ok: true, sub: "u1" });
  });

  it("reuses an answer until the ttl passes, without calling userinfo", async () => {
    const users: Record<string, { sub: string, role: string }> = { t: { sub: "u1", role: "admin" } };
    const issuer = fakeIssuer(users);
    const check = createExternalAdminCheck({ fetch: issuer.fetch, now, ttlMs: 30_000 });
    await check(ISSUER, "Bearer t");
    users.t = { sub: "u1", role: "user" };

    clock += 29_000;
    expect(await check(ISSUER, "Bearer t")).toEqual({ ok: true, sub: "u1" });
    expect(issuer.calls.filter((c) => c.url === USERINFO)).toHaveLength(1);

    clock += 2_000;
    expect(await check(ISSUER, "Bearer t")).toMatchObject({ ok: false, status: 403 });
    // Metadata is only fetched once.
    expect(issuer.calls.filter((c) => c.url === METADATA)).toHaveLength(1);
  });

  it("drops the oldest answers beyond maxEntries", async () => {
    const issuer = fakeIssuer({ a: { sub: "a", role: "admin" }, b: { sub: "b", role: "admin" } });
    const check = createExternalAdminCheck({ fetch: issuer.fetch, now, maxEntries: 1 });
    await check(ISSUER, "Bearer a");
    await check(ISSUER, "Bearer b");
    await check(ISSUER, "Bearer a");
    expect(issuer.calls.filter((c) => c.url === USERINFO)).toHaveLength(3);
  });

  it("puts the well-known segment before an issuer's path (RFC 8414)", async () => {
    const calls: string[] = [];
    const check = createExternalAdminCheck({
      now,
      fetch: async (url) => {
        calls.push(url);
        return url.endsWith("/userinfo")
          ? json(200, { sub: "u1", role: "admin" })
          : json(200, { userinfo_endpoint: "https://auth.example.test/tenant/userinfo" });
      },
    });
    await check("https://auth.example.test/tenant", "Bearer t");
    expect(calls[0]).toBe("https://auth.example.test/.well-known/oauth-authorization-server/tenant");
  });
});

describe("checkIssuer", () => {
  it("accepts https and strips a trailing slash", () => {
    expect(checkIssuer("https://auth.example.test/", { production: true })).toBe("https://auth.example.test");
  });

  it("allows http outside production only", () => {
    expect(checkIssuer("http://localhost:8820", { production: false })).toBe("http://localhost:8820");
    expect(() => checkIssuer("http://localhost:8820", { production: true })).toThrow(/https/);
  });

  it("rejects non-URLs and other schemes", () => {
    expect(() => checkIssuer("auth.example.test", { production: false })).toThrow(/not a URL/);
    expect(() => checkIssuer("ftp://auth.example.test", { production: false })).toThrow(/http/);
  });
});
