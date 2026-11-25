import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { SIGNATURE } from "@roster-lock/utils";
import { TCP_PROOF_SERVICE } from "@roster-lock/direct-ip-coordinator-types";
import { checkNetwork, NegotiatedConnection } from "@roster-lock/direct-ip-coordinator";
import { behindAddress, cleanUp, Coordinator, playGame, player, roomId, startCoordinator, tempDir } from "../src/harness";

type PublicKey = Parameters<typeof SIGNATURE.ASYMMETRIC.verifySignature>[0];
type Client = Extract<NegotiatedConnection, { party: "client" }>;

// The real coordinator and two real clients, on this one computer. Every
// route the coordinator can hand out is reachable from here: the routes
// differ by what the players can prove about each other (a shared temp
// folder, a LAN address that answers) and by where the coordinator thinks
// they are (a proxy rewrites CF-Connecting-IP). What can't be tested here is
// the internet itself - a router's port forwarding, a real NAT, STUN.
describe("direct-IP coordinator, end to end", () => {
  let coordinator: Coordinator;

  beforeAll(async () => { coordinator = await startCoordinator(); });
  afterAll(async () => { await coordinator?.stop(); });
  afterEach(cleanUp);

  // Announces the room, connects both players, and sorts out who hosts.
  async function negotiate(
    a: Awaited<ReturnType<typeof player>>, b: Awaited<ReturnType<typeof player>>,
    options: { urlA?: string, urlB?: string, localAddresses?: Array<string>, preferHost?: "a" | "b" } = {},
  ) {
    const room = roomId();
    await coordinator.announceRoom(room, [a, b]);
    const [ra, rb] = await Promise.all([
      a.negotiate({ coordinatorUrl: options.urlA ?? coordinator.url.href, roomId: room, localAddresses: options.localAddresses, preferHost: options.preferHost === "a" }),
      b.negotiate({ coordinatorUrl: options.urlB ?? coordinator.url.href, roomId: room, localAddresses: options.localAddresses, preferHost: options.preferHost === "b" }),
    ]);
    const [hostPlayer, host, clientPlayer, client] = ra.party === "host" ? [a, ra, b, rb] : [b, rb, a, ra];
    expect(host.party).toBe("host");
    expect(client.party).toBe("client");
    return { hostPlayer, host, clientPlayer, client: client as Client };
  }

  it("connects two players on one computer over localhost", async () => {
    const shared = await tempDir();
    const a = await player("a", { rendezvousDir: shared });
    const b = await player("b", { rendezvousDir: shared });
    const { host, client, hostPlayer } = await negotiate(a, b, { preferHost: "a" });
    expect(hostPlayer).toBe(a);
    expect(client).toMatchObject({ route: "same-computer", hostIp: "127.0.0.1", port: a.port });
    expect(await playGame(host, client)).toBe("hadouken");
  });

  it("connects two players on one network over the LAN address that answered", async () => {
    const a = await player("a");
    const b = await player("b");
    const { host, client } = await negotiate(a, b, { localAddresses: ["127.0.0.1"], preferHost: "b" });
    expect(client).toMatchObject({ route: "same-network", hostIp: "127.0.0.1", port: host.port });
    expect(await playGame(host, client)).toBe("hadouken");
  });

  it("has the preferred player host over the internet when the coordinator can reach it", async () => {
    const a = await player("a");
    const b = await player("b");
    const { hostPlayer, host, client } = await negotiate(a, b, { preferHost: "a" });
    expect(hostPlayer).toBe(a);
    // The address the coordinator saw the host connect from.
    expect(client).toMatchObject({ route: "internet", hostIp: "127.0.0.1", port: a.port });
    expect(await playGame(host, client)).toBe("hadouken");
  });

  it("falls back to the other player when the preferred host can't be reached", async () => {
    const a = await player("a");
    const b = await player("b");
    // a's port can't be reached at the address the coordinator sees.
    const urlA = await behindAddress(coordinator.url, "192.0.2.10");
    const { hostPlayer, host, client } = await negotiate(a, b, { urlA, preferHost: "a" });
    expect(hostPlayer).toBe(b);
    expect(client).toMatchObject({ route: "internet", hostIp: "127.0.0.1", port: b.port });
    expect(await playGame(host, client)).toBe("hadouken");
  });

  it("tunnels over WebRTC when neither player can be reached", async () => {
    const a = await player("a");
    const b = await player("b");
    const urlA = await behindAddress(coordinator.url, "192.0.2.10");
    const urlB = await behindAddress(coordinator.url, "192.0.2.20");
    const { host, client, clientPlayer } = await negotiate(a, b, { urlA, urlB, preferHost: "a" });
    // The client dials its own end of the tunnel; the host's end forwards to
    // the host's game.
    expect(client).toMatchObject({ route: "webrtc", hostIp: "127.0.0.1", port: clientPlayer.port });
    expect(await playGame(host, client)).toBe("hadouken");
  });

  it("turns away a player whose connection isn't signed by its match key", async () => {
    const a = await player("a");
    const stranger = await SIGNATURE.ASYMMETRIC.generateKeyPair();
    const b = await player("b", { signWith: stranger.privateSigningKey as any });
    const room = roomId();
    await coordinator.announceRoom(room, [a, b]);
    await expect(b.negotiate({ coordinatorUrl: coordinator.url.href, roomId: room }))
      .rejects.toThrow(/didn't verify/);
  });

  it("turns away a player for a room relay-server never announced", async () => {
    const a = await player("a");
    await expect(a.negotiate({ coordinatorUrl: coordinator.url.href, roomId: roomId() }))
      .rejects.toThrow(/isn't open/);
  });

  it("reports a reachable game port, signed", async () => {
    const a = await player("a");
    const report = await checkNetwork({ coordinatorUrl: coordinator.url.href, port: a.port });
    expect(report).toMatchObject({ publicIp: "127.0.0.1", tcpReachable: true, portBusy: false });
    const proof = report.tcpProof!;
    expect(proof.payload).toMatchObject({ service: TCP_PROOF_SERVICE, publicIp: "127.0.0.1", port: a.port, tcpReachable: true });
    expect(await SIGNATURE.ASYMMETRIC.verifySignature(coordinator.publicKey as PublicKey, proof.signature, proof.payload)).toBe(true);
  });
});
