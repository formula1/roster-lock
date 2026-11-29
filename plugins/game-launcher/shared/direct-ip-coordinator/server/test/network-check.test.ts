import { describe, it, expect } from "vitest";
import { SIGNATURE } from "@roster-lock/utils";
import app from "../src/index";

type PublicKey = Parameters<typeof SIGNATURE.ASYMMETRIC.verifySignature>[0];

// Every route checks COORDINATOR_API_KEY on an isolate's first request.
const ENV = { COORDINATOR_API_KEY: SIGNATURE.SYMMETRIC.generateKey() };

// No CF-Connecting-IP outside Cloudflare, so the probe has no address to
// dial and reports unreachable - the signing is what's under test here.
describe("GET /network-check", () => {
  it("signs its result so a matchmaker can verify it", async () => {
    const keys = await SIGNATURE.ASYMMETRIC.generateKeyPair();
    const res = await app.request("/network-check?port=7000", {}, { ...ENV, COORDINATOR_SIGNING_KEY: keys.privateSigningKey });
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body.proof.payload).toMatchObject({
      service: "tcp-reachability", publicIp: "unknown", port: 7000, tcpReachable: false, checkedAt: expect.any(Number),
    });
    expect(await SIGNATURE.ASYMMETRIC.verifySignature(
      keys.publicVerificationKey as PublicKey, body.proof.signature, body.proof.payload,
    )).toBe(true);
  });

  it("sends no proof when it has no signing key", async () => {
    const body = await (await app.request("/network-check?port=7000", {}, ENV)).json() as any;
    expect(body.proof).toBeNull();
  });

  it("only checks ports a game could use", async () => {
    expect((await app.request("/network-check?port=22", {}, ENV)).status).toBe(400);
  });
});
