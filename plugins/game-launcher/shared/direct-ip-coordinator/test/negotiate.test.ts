import { connect, createServer } from "node:net";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import { WebSocketServer, WebSocket } from "ws";
import {
  negotiateDirectConnection, coordinatorSocketUrl, signedRegistration, rendezvousFilePath,
} from "../src/negotiate";

// A stand-in for the website's direct-ip-game-coordinator: hands each
// message from the peer to `script`, which replies however the test needs.
function fakeCoordinator(script: (message: any, ws: WebSocket) => Promise<void> | void) {
  const received: Array<{ path: string, message: any }> = [];
  const server = new WebSocketServer({ port: 0 });
  server.on("connection", (ws, request) => {
    ws.on("message", async (data) => {
      const message = JSON.parse(String(data));
      received.push({ path: request.url ?? "", message });
      await script(message, ws);
    });
  });
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, received, close: () => server.close() };
}

function answer(ws: WebSocket, message: unknown) {
  ws.send(JSON.stringify(message));
  ws.close();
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
      localAddresses: ["192.168.1.5"], preferHost: true, rendezvousDir: await tempDir(),
      sign: async (payload: Record<string, unknown>) => `signed:${JSON.stringify(payload)}`,
    };
  }

  it("registers a signed message and resolves with the assigned role", async () => {
    const coordinator = fakeCoordinator((_message, ws) => answer(ws, {
      type: "assigned", party: "client", hostIp: "203.0.113.1", port: 7001, route: "internet",
    }));
    cleanups.push(coordinator.close);

    const role = await negotiateDirectConnection({ ...await base(), coordinatorUrl: coordinator.url });
    expect(role).toMatchObject({ party: "client", hostIp: "203.0.113.1", port: 7001, route: "internet" });

    const [{ path, message }] = coordinator.received;
    expect(path).toBe("/rooms/relay%20room%2F1/ws");
    expect(message).toMatchObject({
      type: "register", roomId: "relay room/1", machineId: "m1", listenPort: GAME_PORT,
      localAddresses: ["192.168.1.5"], preferHost: true, localNonce: expect.stringMatching(/^[0-9a-f]{48}$/),
    });
    const { type: _type, signature, ...unsigned } = message;
    expect(signature).toBe(`signed:${JSON.stringify(signedRegistration(unsigned))}`);
  });

  it("writes its nonce file while negotiating and removes it afterwards", async () => {
    const options = await base();
    let fileDuringNegotiation: string | null = null;
    const coordinator = fakeCoordinator(async (message, ws) => {
      const { readFile } = await import("node:fs/promises");
      fileDuringNegotiation = await readFile(rendezvousFilePath(options.roomId, options.machineId, options.rendezvousDir), "utf8");
      expect(fileDuringNegotiation).toBe(message.localNonce);
      answer(ws, { type: "assigned", party: "host", port: GAME_PORT });
    });
    cleanups.push(coordinator.close);

    await negotiateDirectConnection({ ...options, coordinatorUrl: coordinator.url });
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
    const coordinator = fakeCoordinator((message, ws) => {
      if (message.type === "register") {
        ws.send(JSON.stringify({
          type: "local-check",
          peers: [
            { machineId: "m2", localAddresses: ["192.0.2.1", "127.0.0.1"], listenPort: otherPort },
            { machineId: "m3", localAddresses: [], listenPort: otherPort },
          ],
        }));
        return;
      }
      results = message.results;
      answer(ws, { type: "assigned", party: "host", port: GAME_PORT });
    });
    cleanups.push(coordinator.close);

    await negotiateDirectConnection({ ...options, coordinatorUrl: coordinator.url });
    expect(results).toEqual({
      m2: { fileNonce: "nonce-of-m2", reachableAddress: "127.0.0.1" },
      m3: { fileNonce: null, reachableAddress: null },
    });
  });

  it("holds the game port open while negotiating, then frees it for the game", async () => {
    let portOpenDuringNegotiation = false;
    const coordinator = fakeCoordinator(async (_message, ws) => {
      portOpenDuringNegotiation = await canConnect(GAME_PORT);
      answer(ws, { type: "assigned", party: "host", port: GAME_PORT });
    });
    cleanups.push(coordinator.close);

    expect(await negotiateDirectConnection({ ...await base(), coordinatorUrl: coordinator.url }))
      .toMatchObject({ party: "host", port: GAME_PORT });
    expect(portOpenDuringNegotiation).toBe(true);
    expect(await canConnect(GAME_PORT)).toBe(false);
  });

  it("rejects with the coordinator's reason", async () => {
    const coordinator = fakeCoordinator((_message, ws) => answer(ws, { type: "error", message: "forward TCP port 7000" }));
    cleanups.push(coordinator.close);
    await expect(negotiateDirectConnection({ ...await base(), coordinatorUrl: coordinator.url }))
      .rejects.toThrow("forward TCP port 7000");
  });

  it("rejects when the coordinator can't be reached", async () => {
    await expect(negotiateDirectConnection({ ...await base(), coordinatorUrl: "http://127.0.0.1:1" }))
      .rejects.toThrow(/Couldn't reach/);
  });

  it("builds ws/wss URLs from http/https", () => {
    expect(coordinatorSocketUrl("https://coord.example.com", "r1")).toBe("wss://coord.example.com/rooms/r1/ws");
    expect(coordinatorSocketUrl("http://localhost:8792/", "r1")).toBe("ws://localhost:8792/rooms/r1/ws");
  });

  it("names nonce files by hash, so ids can't escape the folder", () => {
    const path = rendezvousFilePath("../../etc", "passwd", "/base");
    expect(path).toMatch(/^\/base\/[0-9a-f]{64}$/);
  });

  it("opens a peer-to-peer tunnel when the coordinator assigns one", { timeout: 30_000 }, async () => {
    // A coordinator that tunnels "host" <- "client" and relays their signals.
    const sockets = new Map<string, WebSocket>();
    const server = new WebSocketServer({ port: 0 });
    server.on("connection", (ws) => {
      ws.on("message", (data) => {
        const message = JSON.parse(String(data));
        if (message.type === "register") {
          sockets.set(message.machineId, ws);
          if (sockets.size < 2) return;
          sockets.get("host")!.send(JSON.stringify({
            type: "assigned", party: "host", port: GAME_PORT + 10, webrtc: { peers: ["client"], iceServers: [] },
          }));
          sockets.get("client")!.send(JSON.stringify({
            type: "assigned", party: "client", hostIp: "127.0.0.1", port: GAME_PORT + 11, route: "webrtc",
            webrtc: { hostId: "host", iceServers: [] },
          }));
          return;
        }
        if (message.type === "signal") {
          const from = [...sockets.entries()].find(([, socket]) => socket === ws)![0];
          sockets.get(message.to)?.send(JSON.stringify({ type: "signal", from, data: message.data }));
        }
      });
    });
    cleanups.push(() => server.close());
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    const game = createServer((socket) => socket.on("data", (d) => socket.write(d)));
    await new Promise<void>((resolve) => game.listen(GAME_PORT + 10, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => game.close(resolve)));

    const opts = await base();
    const [host, client] = await Promise.all([
      negotiateDirectConnection({ ...opts, machineId: "host", listenPort: GAME_PORT + 12, coordinatorUrl: url }),
      negotiateDirectConnection({ ...opts, machineId: "client", listenPort: GAME_PORT + 11, coordinatorUrl: url }),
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
});
