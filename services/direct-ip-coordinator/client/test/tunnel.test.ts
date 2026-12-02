import { connect, createServer, Server } from "node:net";
import { describe, it, expect, afterEach } from "vitest";
import { createTunnelClient, createTunnelHost, Tunnel } from "../src/tunnel";

// The coordinator's part, in memory: relays each side's ICE candidates to
// the other, and runs the three signalling requests.
async function openPair(options: { gamePort: number, localPort: number }): Promise<[Tunnel, Tunnel]> {
  const host = createTunnelHost({
    gamePort: options.gamePort, iceServers: [], onCandidate: (c) => queueMicrotask(() => client.addRemoteCandidate(c)),
  });
  const client = createTunnelClient({
    localPort: options.localPort, iceServers: [], onCandidate: (c) => queueMicrotask(() => host.addRemoteCandidate(c)),
  });
  const offer = await client.createOffer();
  const answer = await host.answer(offer);
  await client.acceptAnswer(answer);
  return Promise.all([host.opened, client.opened]);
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

    const [host, client] = await openPair({ gamePort: HOST_GAME_PORT, localPort: CLIENT_LOCAL_PORT });
    cleanups.push(() => host.close(), () => client.close());

    expect(await sendAndReceive(CLIENT_LOCAL_PORT, "hadouken")).toBe("HADOUKEN");
    // A second connection gets its own channel.
    expect(await sendAndReceive(CLIENT_LOCAL_PORT, "shoryuken")).toBe("SHORYUKEN");
  });

  it("waits for a host game that isn't listening yet", { timeout: 30_000 }, async () => {
    const [host, client] = await openPair({ gamePort: HOST_GAME_PORT + 2, localPort: CLIENT_LOCAL_PORT + 2 });
    cleanups.push(() => host.close(), () => client.close());

    const reply = sendAndReceive(CLIENT_LOCAL_PORT + 2, "late");
    await new Promise((resolve) => setTimeout(resolve, 600));
    const game = createServer((socket) => socket.on("data", (d) => socket.write(d)));
    await new Promise<void>((resolve) => game.listen(HOST_GAME_PORT + 2, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => game.close(resolve)));
    expect(await reply).toBe("late");
  });

  it("holds candidates that arrive before the other side's description", { timeout: 30_000 }, async () => {
    const game = createServer((socket) => socket.on("data", (d) => socket.write(d)));
    await new Promise<void>((resolve) => game.listen(HOST_GAME_PORT + 6, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => game.close(resolve)));
    // Every candidate is delivered before the answer - the host's before the
    // client has the answer, the client's before the host has the offer.
    const toHost: Array<unknown> = [];
    const toClient: Array<unknown> = [];
    const host = createTunnelHost({ gamePort: HOST_GAME_PORT + 6, iceServers: [], onCandidate: (c) => toClient.push(c) });
    const client = createTunnelClient({ localPort: CLIENT_LOCAL_PORT + 6, iceServers: [], onCandidate: (c) => toHost.push(c) });
    const offer = await client.createOffer();
    await new Promise((resolve) => setTimeout(resolve, 200));
    for (const c of toHost.splice(0)) await host.addRemoteCandidate(c);
    const answer = await host.answer(offer);
    await new Promise((resolve) => setTimeout(resolve, 200));
    for (const c of toClient.splice(0)) await client.addRemoteCandidate(c);
    await client.acceptAnswer(answer);
    const tunnels = await Promise.all([host.opened, client.opened]);
    cleanups.push(...tunnels.map((t) => () => t.close()));
    expect(await sendAndReceive(CLIENT_LOCAL_PORT + 6, "early")).toBe("early");
  });

  it("gives up when the other side never answers", { timeout: 10_000 }, async () => {
    const client = createTunnelClient({ localPort: CLIENT_LOCAL_PORT + 4, iceServers: [], onCandidate() {}, timeoutMs: 1000 });
    await client.createOffer();
    await expect(client.opened).rejects.toThrow(/tunnel/);
  });
});
