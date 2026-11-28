import { describe, it, expect, vi } from "vitest";
import { planConnection, routeBetween, LocalChecks, Peer } from "../src/plan";

function peer(overrides: Partial<Peer> & { machineId: string }): Peer {
  return {
    publicIp: "203.0.113.1", listenPort: 7000, localAddresses: [], localNonce: `nonce-${overrides.machineId}`,
    hostPreference: "Willing to Host", ...overrides,
  };
}

const never = async () => false;
const always = async () => true;
const noChecks: LocalChecks = {};

describe("routeBetween", () => {
  const host = peer({ machineId: "a", localAddresses: ["192.168.1.5"] });
  const client = peer({ machineId: "b", localAddresses: ["192.168.1.9"] });

  it("is the same computer only when the client read the host's nonce", () => {
    const checks = { b: { a: { fileNonce: "nonce-a", reachableAddress: "192.168.1.5" } } };
    expect(routeBetween(host, client, checks)).toEqual({ route: "same-computer", hostIp: "127.0.0.1" });
  });

  it("ignores a nonce that doesn't match", () => {
    const checks = { b: { a: { fileNonce: "stale", reachableAddress: null } } };
    expect(routeBetween(host, client, checks).route).toBe("internet");
  });

  it("is the same network only when the client actually reached a LAN address", () => {
    const checks = { b: { a: { fileNonce: null, reachableAddress: "192.168.1.5" } } };
    expect(routeBetween(host, client, checks)).toEqual({ route: "same-network", hostIp: "192.168.1.5" });
  });

  it("doesn't trust a shared public IP on its own (nested networks)", () => {
    expect(routeBetween(host, client, noChecks)).toEqual({ route: "internet", hostIp: "203.0.113.1" });
  });

  it("ignores a reachable address the host never reported", () => {
    const checks = { b: { a: { fileNonce: null, reachableAddress: "10.9.9.9" } } };
    expect(routeBetween(host, client, checks).route).toBe("internet");
  });
});

describe("planConnection", () => {
  it("connects one computer over localhost, without probing", async () => {
    const probe = vi.fn(never);
    const plan = await planConnection([
      peer({ machineId: "a", hostPreference: "Likes Hosting" }),
      peer({ machineId: "b" }),
    ], { b: { a: { fileNonce: "nonce-a", reachableAddress: null } } }, probe);
    expect(plan).toEqual({
      ok: true, hostId: "a",
      assignments: {
        a: { party: "host", port: 7000 },
        b: { party: "client", hostIp: "127.0.0.1", port: 7000, route: "same-computer" },
      },
    });
    expect(probe).not.toHaveBeenCalled();
  });

  it("connects one network over the address the client reached", async () => {
    const plan = await planConnection([
      peer({ machineId: "a", localAddresses: ["192.168.1.5"], hostPreference: "Likes Hosting" }),
      peer({ machineId: "b", localAddresses: ["192.168.1.9"] }),
    ], { b: { a: { fileNonce: null, reachableAddress: "192.168.1.5" } } }, never);
    expect(plan).toMatchObject({ ok: true, hostId: "a", assignments: { b: { hostIp: "192.168.1.5", route: "same-network" } } });
  });

  it("hosts on whichever player the other could reach locally", async () => {
    const plan = await planConnection([
      peer({ machineId: "a", localAddresses: ["10.0.0.5"], hostPreference: "Likes Hosting" }),
      peer({ machineId: "b", localAddresses: ["10.0.1.7"] }),
    ], { a: { b: { fileNonce: null, reachableAddress: "10.0.1.7" } } }, never);
    expect(plan).toMatchObject({ ok: true, hostId: "b", assignments: { a: { hostIp: "10.0.1.7", route: "same-network" } } });
  });

  it("hosts on the preferred player when they're reachable from the internet", async () => {
    const plan = await planConnection([
      peer({ machineId: "a", publicIp: "203.0.113.1", hostPreference: "Likes Hosting" }),
      peer({ machineId: "b", publicIp: "198.51.100.7" }),
    ], noChecks, always);
    expect(plan).toMatchObject({ ok: true, hostId: "a", assignments: { b: { hostIp: "203.0.113.1", route: "internet" } } });
  });

  it("falls back to the other player when the preferred host isn't reachable", async () => {
    const plan = await planConnection([
      peer({ machineId: "a", publicIp: "203.0.113.1", hostPreference: "Likes Hosting" }),
      peer({ machineId: "b", publicIp: "198.51.100.7", listenPort: 7001 }),
    ], noChecks, async (p) => p.machineId === "b");
    expect(plan).toEqual({
      ok: true, hostId: "b",
      assignments: {
        b: { party: "host", port: 7001 },
        a: { party: "client", hostIp: "198.51.100.7", port: 7001, route: "internet" },
      },
    });
  });

  it("fails with a reason when nobody can host", async () => {
    const plan = await planConnection([peer({ machineId: "a" }), peer({ machineId: "b" })], noChecks, never);
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.reason).toContain("forward TCP port 7000");
  });

  it("falls back to a tunnel when nobody can host and tunnels are on", async () => {
    const iceServers = [{ urls: "stun:stun.example.com:3478" }];
    const plan = await planConnection(
      [peer({ machineId: "a", hostPreference: "Likes Hosting" }), peer({ machineId: "b", listenPort: 7001 })],
      noChecks, never, { webrtc: { iceServers } },
    );
    expect(plan).toEqual({
      ok: true, hostId: "a",
      assignments: {
        a: { party: "host", port: 7000, webrtc: { peers: ["b"], iceServers } },
        b: { party: "client", hostIp: "127.0.0.1", port: 7001, route: "webrtc", webrtc: { hostId: "a", iceServers } },
      },
    });
  });

  it("tries players who like hosting before those merely willing", async () => {
    const plan = await planConnection(
      [peer({ machineId: "a" }), peer({ machineId: "b", hostPreference: "Likes Hosting" })], noChecks, always,
    );
    expect(plan).toMatchObject({ ok: true, hostId: "b" });
  });

  it("never makes a player who opted out the direct host, even when they're reachable", async () => {
    const opted = peer({ machineId: "a", hostPreference: "Do not Host" });
    const direct = await planConnection([opted, peer({ machineId: "b" })], noChecks, always);
    expect(direct).toMatchObject({ ok: true, hostId: "b", assignments: { a: { party: "client", route: "internet" } } });
    // Only a is reachable - but a opted out, so it's a tunnel.
    const tunnel = await planConnection(
      [opted, peer({ machineId: "b" })], noChecks, async (p) => p.machineId === "a", { webrtc: { iceServers: [] } },
    );
    expect(tunnel).toMatchObject({ ok: true, assignments: { b: { route: "webrtc" } } });
  });

  it("tunnels when nobody allows hosting a direct connection", async () => {
    const plan = await planConnection(
      [peer({ machineId: "a", hostPreference: "Do not Host" }), peer({ machineId: "b", hostPreference: "Do not Host" })],
      noChecks, always, { webrtc: { iceServers: [] } },
    );
    expect(plan).toMatchObject({ ok: true, hostId: "a", assignments: { b: { route: "webrtc" } } });
  });

  it("ignores hosting preference when choosing the tunnel's hub", async () => {
    const plan = await planConnection(
      [peer({ machineId: "b", hostPreference: "Likes Hosting" }), peer({ machineId: "a", hostPreference: "Do not Host" })],
      noChecks, never, { webrtc: { iceServers: [] } },
    );
    expect(plan).toMatchObject({ ok: true, hostId: "a", assignments: { b: { party: "client", route: "webrtc" } } });
  });

  it("fails when nobody allows hosting and tunnels are off", async () => {
    const plan = await planConnection(
      [peer({ machineId: "a", hostPreference: "Do not Host" }), peer({ machineId: "b", hostPreference: "Do not Host" })],
      noChecks, always,
    );
    expect(plan).toEqual({ ok: false, reason: expect.stringMatching(/allows hosting/) });
  });

  it("still prefers a direct connection when tunnels are on", async () => {
    const plan = await planConnection(
      [peer({ machineId: "a" }), peer({ machineId: "b" })], noChecks, always, { webrtc: { iceServers: [] } },
    );
    expect(plan).toMatchObject({ ok: true, assignments: { b: { route: "internet" } } });
  });

  it("treats a probe that throws as unreachable", async () => {
    const plan = await planConnection(
      [peer({ machineId: "a" }), peer({ machineId: "b" })], noChecks,
      async () => { throw new Error("connect failed"); },
    );
    expect(plan.ok).toBe(false);
  });

  it("probes each player at most once", async () => {
    const probe = vi.fn(never);
    await planConnection([peer({ machineId: "a" }), peer({ machineId: "b" })], noChecks, probe);
    expect(probe).toHaveBeenCalledTimes(2);
  });
});
