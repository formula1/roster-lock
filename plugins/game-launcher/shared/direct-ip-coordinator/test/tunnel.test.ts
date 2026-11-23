import { connect, createServer, Server } from "node:net";
import { describe, it, expect, afterEach } from "vitest";
import { openTunnelClient, openTunnelHost, Signal, SignalChannel, Tunnel } from "../src/tunnel";

// Two signal channels wired to each other in memory - what the coordinator's
// WebSocket relay does between two match-agents.
function signalPair(): [SignalChannel, SignalChannel] {
  const handlers: [Array<(s: Signal) => void>, Array<(s: Signal) => void>] = [[], []];
  const side = (mine: 0 | 1): SignalChannel => ({
    send: (signal) => queueMicrotask(() => handlers[mine === 0 ? 1 : 0].forEach((h) => h(signal))),
    onSignal: (handler) => { handlers[mine].push(handler); },
  });
  return [side(0), side(1)];
}

function sendAndReceive(port: number, message: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port }, () => socket.write(message));
    let received = "";
    socket.on("data", (data) => {
      received += data.toString();
      if (received.length >= message.length) { socket.end(); resolve(received); }
    });
    socket.on("error", reject);
  });
}

const HOST_GAME_PORT = 19030;
const CLIENT_LOCAL_PORT = 19031;

describe("peer-to-peer tunnel", () => {
  const cleanups: Array<() => unknown> = [];
  afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

  it("carries a game's TCP connection to the other player's game and back", { timeout: 30_000 }, async () => {
    // The host's game: echoes whatever it receives, upper-cased.
    const game: Server = createServer((socket) => socket.on("data", (d) => socket.write(d.toString().toUpperCase())));
    await new Promise<void>((resolve) => game.listen(HOST_GAME_PORT, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => game.close(resolve)));

    const [hostSignals, clientSignals] = signalPair();
    const [host, client]: [Tunnel, Tunnel] = await Promise.all([
      openTunnelHost({ gamePort: HOST_GAME_PORT, iceServers: [], signals: hostSignals }),
      openTunnelClient({ localPort: CLIENT_LOCAL_PORT, iceServers: [], signals: clientSignals }),
    ]);
    cleanups.push(() => host.close(), () => client.close());

    expect(await sendAndReceive(CLIENT_LOCAL_PORT, "hadouken")).toBe("HADOUKEN");
    // A second connection gets its own channel.
    expect(await sendAndReceive(CLIENT_LOCAL_PORT, "shoryuken")).toBe("SHORYUKEN");
  });

  it("waits for a host game that isn't listening yet", { timeout: 30_000 }, async () => {
    const [hostSignals, clientSignals] = signalPair();
    const [host, client] = await Promise.all([
      openTunnelHost({ gamePort: HOST_GAME_PORT + 2, iceServers: [], signals: hostSignals }),
      openTunnelClient({ localPort: CLIENT_LOCAL_PORT + 2, iceServers: [], signals: clientSignals }),
    ]);
    cleanups.push(() => host.close(), () => client.close());

    const reply = sendAndReceive(CLIENT_LOCAL_PORT + 2, "late");
    await new Promise((resolve) => setTimeout(resolve, 600));
    const game = createServer((socket) => socket.on("data", (d) => socket.write(d)));
    await new Promise<void>((resolve) => game.listen(HOST_GAME_PORT + 2, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => game.close(resolve)));
    expect(await reply).toBe("late");
  });

  it("gives up when the other side never answers", { timeout: 10_000 }, async () => {
    const silent: SignalChannel = { send() {}, onSignal() {} };
    await expect(openTunnelClient({ localPort: CLIENT_LOCAL_PORT + 4, iceServers: [], signals: silent, timeoutMs: 1000 }))
      .rejects.toThrow(/tunnel/);
  });
});
