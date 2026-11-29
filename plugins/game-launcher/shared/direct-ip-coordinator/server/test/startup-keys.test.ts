import { describe, it, expect, vi } from "vitest";
import app from "../src/index";

// The first-request key check is remembered per module (one per isolate in
// production), so these run in order: failures aren't remembered, and the
// first success is.
describe("COORDINATOR_API_KEY check on first request", () => {
  it("fails every route while the key is missing", async () => {
    expect((await app.request("/network-check?port=7000", {}, {})).status).toBe(500);
  });

  it("fails every route on a non-hex key in production", async () => {
    const env = { ENVIRONMENT: "production", COORDINATOR_API_KEY: "not so secret" };
    expect((await app.request("/network-check?port=7000", {}, env)).status).toBe(500);
  });

  it("warns once on a non-hex key outside production, then serves", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const env = { ENVIRONMENT: "development", COORDINATOR_API_KEY: "not so secret" };
    expect((await app.request("/network-check?port=7000", {}, env)).status).toBe(200);
    expect((await app.request("/network-check?port=7000", {}, env)).status).toBe(200);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/COORDINATOR_API_KEY/);
    warn.mockRestore();
  });
});
