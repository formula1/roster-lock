import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SIGNATURE } from "@roster-lock/utils";
import { HostPreference, TCP_PROOF_SERVICE } from "@roster-lock/direct-ip-coordinator-types";
import { checkNetwork } from "@roster-lock/direct-ip-coordinator";
import {
  behindAddress, cleanUp, ClientConnection, Coordinator, NegotiatedConnection, Player,
  playGame, playGameWith, player, roomId, startCoordinator, tempDir,
} from "../src/harness";

type PublicKey = Parameters<typeof SIGNATURE.ASYMMETRIC.verifySignature>[0];

// The real coordinator and real clients, on this one computer. Every route
// the coordinator can hand out is reachable from here: the routes differ by
// what the players can prove about each other (a shared temp folder, a LAN
// address that answers) and by where the coordinator thinks they are (a
// proxy rewrites CF-Connecting-IP). What can't be tested here is the
// internet itself - a router's port forwarding, a real NAT, STUN.
describe("direct-IP coordinator, end to end", () => {
  let coordinator: Coordinator;

  beforeAll(async () => { coordinator = await startCoordinator(); });
  afterAll(async () => { await coordinator?.stop(); });
  afterEach(cleanUp);

  type Joining = { player: Player, url?: string, hostPreference?: HostPreference };

  // Announces the room, connects every player at once, and sorts out who
  // hosts. Afterwards the room has always deleted itself.
  async function negotiate(joining: Array<Joining>, options: { localAddresses?: Array<string> } = {}) {
    const room = roomId();
    await coordinator.announceRoom(room, joining.map((j) => j.player));
    const results: Array<NegotiatedConnection> = await Promise.all(joining.map((j) => j.player.negotiate({
      coordinatorUrl: j.url ?? coordinator.url.href, roomId: room,
      localAddresses: options.localAddresses, hostPreference: j.hostPreference,
    })));
    const hosts = results.filter((r) => r.party === "host");
    expect(hosts).toHaveLength(1);
    const hostIndex = results.indexOf(hosts[0]);
    // Everything about the match is gone from the coordinator.
    await vi.waitFor(async () => expect(await coordinator.roomIsOpen(room)).toBe(false));
    return {
      room,
      hostPlayer: joining[hostIndex].player,
      host: hosts[0],
      clients: results.filter((r): r is ClientConnection => r.party === "client"),
      clientPlayers: joining.filter((_j, i) => i !== hostIndex).map((j) => j.player),
    };
  }

  it("connects two players on one computer over localhost", async () => {
    const shared = await tempDir();
    const a = await player("a", { rendezvousDir: shared });
    const b = await player("b", { rendezvousDir: shared });
    const { host, clients: [client], hostPlayer } = await negotiate([{ player: a, hostPreference: "Likes Hosting" }, { player: b }]);
    expect(hostPlayer).toBe(a);
    expect(client).toMatchObject({ route: "same-computer", hostIp: "127.0.0.1", port: a.port });
    expect(await playGame(host, client)).toBe("hadouken");
  });

  it("connects two players on one network over the LAN address that answered", async () => {
    const a = await player("a");
    const b = await player("b");
    const { host, clients: [client] } = await negotiate([{ player: a }, { player: b, hostPreference: "Likes Hosting" }], { localAddresses: ["127.0.0.1"] });
    expect(client).toMatchObject({ route: "same-network", hostIp: "127.0.0.1", port: host.port });
    expect(await playGame(host, client)).toBe("hadouken");
  });

  it("has the preferred player host over the internet when the coordinator can reach it", async () => {
    const a = await player("a");
    const b = await player("b");
    const { hostPlayer, host, clients: [client] } = await negotiate([{ player: a, hostPreference: "Likes Hosting" }, { player: b }]);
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
    const { hostPlayer, host, clients: [client] } = await negotiate([{ player: a, url: urlA, hostPreference: "Likes Hosting" }, { player: b }]);
    expect(hostPlayer).toBe(b);
    expect(client).toMatchObject({ route: "internet", hostIp: "127.0.0.1", port: b.port });
    expect(await playGame(host, client)).toBe("hadouken");
  });

  it("never has a player who opted out host directly, even when only they can be reached", async () => {
    const a = await player("a");
    const b = await player("b");
    // Only a could be reached directly - but a won't open its port, so it's
    // a tunnel, where hosting preference doesn't apply.
    const urlB = await behindAddress(coordinator.url, "192.0.2.20");
    const { host, clients: [client], clientPlayers: [clientPlayer] } = await negotiate([
      { player: a, hostPreference: "Do not Host" }, { player: b, url: urlB },
    ]);
    expect(client).toMatchObject({ route: "webrtc", hostIp: "127.0.0.1", port: clientPlayer.port });
    expect(await playGame(host, client)).toBe("hadouken");
  });

  it("tunnels over WebRTC when neither player can be reached", async () => {
    const a = await player("a");
    const b = await player("b");
    const urlA = await behindAddress(coordinator.url, "192.0.2.10");
    const urlB = await behindAddress(coordinator.url, "192.0.2.20");
    const { host, clients: [client], clientPlayers: [clientPlayer] } = await negotiate([
      { player: a, url: urlA, hostPreference: "Likes Hosting" }, { player: b, url: urlB },
    ]);
    // The client dials its own end of the tunnel; the host's end forwards to
    // the host's game.
    expect(client).toMatchObject({ route: "webrtc", hostIp: "127.0.0.1", port: clientPlayer.port });
    expect(await playGame(host, client)).toBe("hadouken");
  });

  describe("more than two players", () => {
    it("has one reachable host serve every other player over the internet", async () => {
      const players = await Promise.all(["a", "b", "c"].map((id) => player(id)));
      const { hostPlayer, host, clients } = await negotiate(players.map((p, i) => ({ player: p, hostPreference: i === 1 ? "Likes Hosting" : undefined })));
      expect(hostPlayer).toBe(players[1]);
      expect(clients).toHaveLength(2);
      for (const client of clients) {
        expect(client).toMatchObject({ route: "internet", hostIp: "127.0.0.1", port: players[1].port });
      }
      expect(await playGameWith(host, clients)).toEqual(["hadouken", "hadouken"]);
    });

    it("connects three players on one computer over localhost", async () => {
      const shared = await tempDir();
      const players = await Promise.all(["a", "b", "c"].map((id) => player(id, { rendezvousDir: shared })));
      const { host, clients } = await negotiate(players.map((p, i) => ({ player: p, hostPreference: i === 0 ? "Likes Hosting" : undefined })));
      for (const client of clients) expect(client).toMatchObject({ route: "same-computer", hostIp: "127.0.0.1" });
      expect(await playGameWith(host, clients)).toEqual(["hadouken", "hadouken"]);
    });

    it("tunnels from the host to every other player when nobody can be reached", async () => {
      const players = await Promise.all(["a", "b", "c", "d"].map((id) => player(id)));
      const urls = await Promise.all(players.map((_p, i) => behindAddress(coordinator.url, `192.0.2.${10 + i}`)));
      const { host, clients, clientPlayers } = await negotiate(players.map((p, i) => ({ player: p, url: urls[i], hostPreference: i === 0 ? "Likes Hosting" : undefined })));
      expect(clients).toHaveLength(3);
      clients.forEach((client, i) => {
        // Each client dials its own end of its own tunnel to the host.
        expect(client).toMatchObject({ route: "webrtc", hostIp: "127.0.0.1", port: clientPlayers[i].port });
      });
      expect(await playGameWith(host, clients)).toEqual(["hadouken", "hadouken", "hadouken"]);
    });
  });

  it("refuses the connection for a room relay-server never announced", async () => {
    const a = await player("a");
    await expect(a.negotiate({ coordinatorUrl: coordinator.url.href, roomId: roomId() }))
      .rejects.toThrow(/room isn't open/);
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

  it("reports a reachable game port, signed", async () => {
    const a = await player("a");
    const report = await checkNetwork({ coordinatorUrl: coordinator.url.href, port: a.port });
    expect(report).toMatchObject({ publicIp: "127.0.0.1", tcpReachable: true, portBusy: false });
    const proof = report.tcpProof!;
    expect(proof.payload).toMatchObject({ service: TCP_PROOF_SERVICE, publicIp: "127.0.0.1", port: a.port, tcpReachable: true });
    expect(await SIGNATURE.ASYMMETRIC.verifySignature(coordinator.publicKey as PublicKey, proof.signature, proof.payload)).toBe(true);
  });
});
