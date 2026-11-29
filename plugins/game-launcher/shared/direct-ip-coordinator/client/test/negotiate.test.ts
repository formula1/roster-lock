import { connect, createServer } from "node:net";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, afterEach, vi } from "vitest";
import { WebSocketServer, WebSocket } from "ws";
import { MessageBridge } from "@roster-lock/utils";
import { coordinatorSocketUrl, signedConnection } from "@roster-lock/direct-ip-coordinator-types";
import { negotiateDirectConnection, rendezvousFilePath } from "../src/negotiate";

// negotiateDirectConnection reads this machine's LAN addresses itself; pin
// them so the register request is predictable.
vi.mock("../src/localAddress", () => ({ getLocalNetworkAddresses: () => ["192.168.1.5"] }));

// A stand-in for the website's direct-ip-game-coordinator: one MessageBridge
// per connection. `onRegister` runs for each peer's register request and
// drives whatever the test needs from there.
type FakePeer = { bridge: MessageBridge, ws: WebSocket, url: URL, machineId: string, register: any };
function fakeCoordinator(onRegister: (peer: FakePeer) => unknown) {
  const peers: Array<FakePeer> = [];
  const server = new WebSocketServer({ port: 0 });
  server.on("connection", (ws, request) => {
    const url = new URL(request.url ?? "/", "ws://coordinator");
    const bridge = new MessageBridge((message) => ws.send(JSON.stringify(message)));
    ws.on("message", (data) => { bridge.handleMessage(JSON.parse(String(data))).catch(() => {}); });
    ws.on("close", () => bridge.destroy());
    bridge.onRequest("register", async (register) => {
      const peer = { bridge, ws, url, machineId: url.searchParams.get("machineId") ?? "", register };
      peers.push(peer);
      // After the register response goes out, like the real coordinator.
      setTimeout(() => onRegister(peer), 0);
      return null;
    });
  });
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, peers, close: () => server.close() };
}

function canConnect(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
  });
}

const GAME_PORT = 19020;

describe("negotiateDirectConnection", () => {
  const cleanups: Array<() => unknown> = [];
  afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

  async function tempDir() {
    const dir = await mkdtemp(join(tmpdir(), "negotiate-test-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    return dir;
  }

  async function base() {
    return {
      roomId: "relay room/1", machineId: "m1", listenPort: GAME_PORT,
      hostPreference: "Likes Hosting", rendezvousDir: await tempDir(),
      sign: async (payload: Record<string, unknown>) => `signed:${JSON.stringify(payload)}`,
    };
  }

  function coordinator(onRegister: (peer: FakePeer) => unknown) {
    const fake = fakeCoordinator(onRegister);
    cleanups.push(fake.close);
    return fake;
  }

  it("connects signed, registers, and resolves with the assigned role", async () => {
    const fake = coordinator(({ bridge }) => bridge.sendEvent("assigned", {
      party: "client", hostIp: "203.0.113.1", port: 7001, route: "internet",
    }));

    const role = await negotiateDirectConnection({ ...await base(), coordinatorUrl: fake.url });
    expect(role).toMatchObject({ party: "client", hostIp: "203.0.113.1", port: 7001, route: "internet" });

    const [{ url, register }] = fake.peers;
    expect(url.pathname).toBe("/rooms/relay%20room%2F1/ws");
    // Signed connection, so the coordinator can turn away anyone not in the match.
    const timestamp = Number(url.searchParams.get("t"));
    expect(url.searchParams.get("machineId")).toBe("m1");
    expect(url.searchParams.get("sig")).toBe(
      `signed:${JSON.stringify(signedConnection({ roomId: "relay room/1", machineId: "m1", timestamp }))}`,
    );
    expect(register).toEqual({
      listenPort: GAME_PORT, localAddresses: ["192.168.1.5"], hostPreference: "Likes Hosting",
      localNonce: expect.stringMatching(/^[0-9a-f]{48}$/),
    });
  });

  it("writes its nonce file while negotiating and removes it afterwards", async () => {
    const options = await base();
    let fileDuringNegotiation: string | null = null;
    const fake = coordinator(async ({ bridge, register }) => {
      fileDuringNegotiation = await readFile(rendezvousFilePath(options.roomId, options.machineId, options.rendezvousDir), "utf8");
      expect(fileDuringNegotiation).toBe(register.localNonce);
      bridge.sendEvent("assigned", { party: "host", port: GAME_PORT });
    });

    await negotiateDirectConnection({ ...options, coordinatorUrl: fake.url });
    expect(fileDuringNegotiation).not.toBeNull();
    expect(await readdir(options.rendezvousDir)).toEqual([]);
  });

  it("answers a local check with the other machine's nonce and the LAN address it reached", async () => {
    const options = await base();
    // "m2" on this computer: its nonce file, and its held game port.
    await mkdir(options.rendezvousDir, { recursive: true });
    await writeFile(rendezvousFilePath(options.roomId, "m2", options.rendezvousDir), "nonce-of-m2");
    const otherPort = GAME_PORT + 1;
    const other = createServer((socket) => socket.destroy()).listen(otherPort);
    cleanups.push(() => new Promise((resolve) => other.close(resolve)));

    let results: any = null;
    const fake = coordinator(async ({ bridge }) => {
      results = await bridge.sendRequest("local-check", {
        peers: [
          { machineId: "m2", localAddresses: ["192.0.2.1", "127.0.0.1"], listenPort: otherPort },
          { machineId: "m3", localAddresses: [], listenPort: otherPort },
        ],
      });
      bridge.sendEvent("assigned", { party: "host", port: GAME_PORT });
    });

    await negotiateDirectConnection({ ...options, coordinatorUrl: fake.url });
    expect(results).toEqual({
      m2: { fileNonce: "nonce-of-m2", reachableAddress: "127.0.0.1" },
      m3: { fileNonce: null, reachableAddress: null },
    });
  });

  it("holds the game port open while negotiating, then frees it for the game", async () => {
    let portOpenDuringNegotiation = false;
    const fake = coordinator(async ({ bridge }) => {
      portOpenDuringNegotiation = await canConnect(GAME_PORT);
      bridge.sendEvent("assigned", { party: "host", port: GAME_PORT });
    });

    expect(await negotiateDirectConnection({ ...await base(), coordinatorUrl: fake.url }))
      .toMatchObject({ party: "host", port: GAME_PORT });
    expect(portOpenDuringNegotiation).toBe(true);
    expect(await canConnect(GAME_PORT)).toBe(false);
  });

  it("rejects with the coordinator's reason", async () => {
    const fake = coordinator(({ bridge }) => bridge.sendEvent("error", { message: "forward TCP port 7000" }));
    await expect(negotiateDirectConnection({ ...await base(), coordinatorUrl: fake.url }))
      .rejects.toThrow("forward TCP port 7000");
  });

  it("rejects with the coordinator's reason for turning the connection away", async () => {
    // What the coordinator does to a connection that doesn't authenticate.
    const server = new WebSocketServer({ port: 0 });
    server.on("connection", (ws) => {
      ws.send(JSON.stringify({ messageType: "event", path: "error", value: { message: "This room isn't open" } }));
      ws.close(1008, "rejected");
    });
    cleanups.push(() => server.close());
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    await expect(negotiateDirectConnection({ ...await base(), coordinatorUrl: url })).rejects.toThrow("This room isn't open");
  });

  it("rejects when the coordinator can't be reached", async () => {
    await expect(negotiateDirectConnection({ ...await base(), coordinatorUrl: "http://127.0.0.1:1" }))
      .rejects.toThrow(/Couldn't connect to the game coordinator/);
  });

  it("builds ws/wss URLs from http/https", () => {
    expect(coordinatorSocketUrl("https://coord.example.com", "r1")).toBe("wss://coord.example.com/rooms/r1/ws");
    expect(coordinatorSocketUrl("http://localhost:8792/", "r1")).toBe("ws://localhost:8792/rooms/r1/ws");
    expect(coordinatorSocketUrl("https://coord.example.com", "r1", { machineId: "m 1", timestamp: 5, signature: "ab+c" }))
      .toBe("wss://coord.example.com/rooms/r1/ws?machineId=m+1&t=5&sig=ab%2Bc");
  });

  it("names nonce files by hash, so ids can't escape the folder", () => {
    const path = rendezvousFilePath("../../etc", "passwd", "/base");
    expect(path).toMatch(/^\/base\/[0-9a-f]{64}$/);
  });

  describe("tunnel", () => {
    // Tunnels "host" <- "client" the way the real coordinator does: assigns
    // both, relays ICE candidates, and runs the three signalling requests.
    function tunnellingCoordinator(ports: { host: number, client: number }) {
      const byMachine = new Map<string, FakePeer>();
      const fake = coordinator(async (peer) => {
        byMachine.set(peer.machineId, peer);
        peer.bridge.onEvent("ice-candidate", ({ to, candidate }) => {
          byMachine.get(to)?.bridge.sendEvent("ice-candidate", { from: peer.machineId, candidate });
        });
        if (byMachine.size < 2) return;
        const host = byMachine.get("host")!.bridge;
        const client = byMachine.get("client")!.bridge;
        host.sendEvent("assigned", { party: "host", port: ports.host, webrtc: { peers: ["client"], iceServers: [] } });
        client.sendEvent("assigned", {
          party: "client", hostIp: "127.0.0.1", port: ports.client, route: "webrtc", webrtc: { hostId: "host", iceServers: [] },
        });
        const offer = await client.sendRequest("get-offer", { peerId: "host" });
        const answer = await host.sendRequest("offer-for-answer", { peerId: "client", offer });
        await client.sendRequest("send-answer", { peerId: "host", answer });
      });
      return fake;
    }

    it("opens a peer-to-peer tunnel when the coordinator assigns one", { timeout: 30_000 }, async () => {
      const fake = tunnellingCoordinator({ host: GAME_PORT + 10, client: GAME_PORT + 11 });
      const game = createServer((socket) => socket.on("data", (d) => socket.write(d)));
      await new Promise<void>((resolve) => game.listen(GAME_PORT + 10, "127.0.0.1", resolve));
      cleanups.push(() => new Promise((resolve) => game.close(resolve)));

      const opts = await base();
      const [host, client] = await Promise.all([
        negotiateDirectConnection({ ...opts, machineId: "host", listenPort: GAME_PORT + 12, coordinatorUrl: fake.url }),
        negotiateDirectConnection({ ...opts, machineId: "client", listenPort: GAME_PORT + 11, coordinatorUrl: fake.url }),
      ]);
      cleanups.push(() => host.close(), () => client.close());
      expect(client).toMatchObject({ party: "client", hostIp: "127.0.0.1", port: GAME_PORT + 11, route: "webrtc" });

      const echoed = await new Promise<string>((resolve, reject) => {
        const socket = connect({ host: "127.0.0.1", port: GAME_PORT + 11 }, () => socket.write("ping"));
        socket.on("data", (d) => { socket.end(); resolve(d.toString()); });
        socket.on("error", reject);
      });
      expect(echoed).toBe("ping");
    });

    it("refuses to make an offer for a tunnel it wasn't assigned", async () => {
      let refusal: unknown = null;
      const fake = coordinator(async ({ bridge }) => {
        bridge.sendEvent("assigned", { party: "host", port: GAME_PORT, webrtc: { peers: ["other"], iceServers: [] } });
        refusal = await bridge.sendRequest("get-offer", { peerId: "other" }).catch((e) => e);
        bridge.sendEvent("error", { message: "done" });
      });
      await expect(negotiateDirectConnection({ ...await base(), coordinatorUrl: fake.url })).rejects.toThrow("done");
      expect(String(refusal)).toMatch(/Not this machine's tunnel/);
    });
  });
});
