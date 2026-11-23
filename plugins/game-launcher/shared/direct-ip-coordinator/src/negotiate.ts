import { createServer, connect, Server } from "node:net";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IceServer, Signal, SignalChannel, Tunnel, openTunnelClient, openTunnelHost } from "./tunnel";
import { ConnectionFailedError } from "./errors";

// Client half of the negotiating rendezvous (the website's
// services/direct-ip-game-coordinator). Unlike registerAsHost /
// awaitHostAddress, neither side is told up front whether it hosts: both
// register, and the coordinator decides -
//   same computer (this machine read the other's temp-file nonce) ->
//     127.0.0.1
//   same network (this machine connected to the other's LAN address) ->
//     that address
//   otherwise whichever player the coordinator can reach from the internet
//     hosts
//   and if nobody can be reached, a peer-to-peer WebRTC tunnel (tunnel.ts) -
//     only when the coordinator has tunnels switched on.
// The coordinator's wire protocol (plain JSON over WebSocket) is defined in
// that service's src/protocol.ts; keep the two in step.

export const NEGOTIATE_SIGNATURE_SERVICE = "direct-ip-rendezvous";

export type NegotiatedRole =
  | { party: "host", port: number }
  | { party: "client", hostIp: string, port: number, route: string };

// close() ends the tunnel, if one was opened - call it once the game exits.
// A no-op for a direct connection.
export type NegotiatedConnection = NegotiatedRole & { close(): Promise<void> };

type WebRTCAssignment =
  | { peers: Array<string>, iceServers: Array<IceServer> }
  | { hostId: string, iceServers: Array<IceServer> };

export type NegotiateOptions = {
  coordinatorUrl: string,
  roomId: string,
  machineId: string,
  listenPort: number,
  localAddresses: Array<string>,
  // The matchmaker's choice of host - tried first, not guaranteed.
  preferHost: boolean,
  // Signs the registration with this machine's per-match relay key (the
  // coordinator checks it against the key relay-server registered).
  sign: (payload: Record<string, unknown>) => Promise<string>,
  timeoutMs?: number,
  // Override for tests; defaults to <os tmpdir>/roster-lock-rendezvous.
  rendezvousDir?: string,
};

// What gets signed - must match the coordinator's signedRegistration.
export function signedRegistration(message: {
  roomId: string, machineId: string, listenPort: number, localAddresses: Array<string>,
  localNonce: string, preferHost: boolean, timestamp: number,
}): Record<string, unknown> {
  return {
    service: NEGOTIATE_SIGNATURE_SERVICE,
    roomId: message.roomId,
    machineId: message.machineId,
    listenPort: message.listenPort,
    localAddresses: message.localAddresses,
    localNonce: message.localNonce,
    preferHost: message.preferHost,
    timestamp: message.timestamp,
  };
}

// Holds the game port open while negotiating, so the coordinator's
// reachability probe has something to connect to. Accepted connections are
// closed straight away. If the port is busy the probe just fails for this
// machine - it can still be a client.
export function holdPort(port: number): Promise<Server | null> {
  return new Promise((resolve) => {
    const server = createServer((socket) => socket.destroy());
    server.once("error", () => resolve(null));
    server.listen(port, () => resolve(server));
  });
}

export function releasePort(server: Server | null): Promise<void> {
  return new Promise((resolve) => {
    if (!server) return resolve();
    server.close(() => resolve());
  });
}

// Where a machine's rendezvous nonce lives. Named by a hash, never by a
// path the coordinator sends: answering a local check only ever reads files
// in this one folder, so a coordinator can't use it to read anything else.
// Two match-agents on one computer (same OS user, or a shared temp dir) see
// each other's files; a different machine never does.
const RENDEZVOUS_DIR = join(tmpdir(), "roster-lock-rendezvous");
export function rendezvousFilePath(roomId: string, machineId: string, dir: string = RENDEZVOUS_DIR): string {
  return join(dir, createHash("sha256").update(`${roomId}\n${machineId}`).digest("hex"));
}

async function readNonce(path: string): Promise<string | null> {
  try {
    return (await readFile(path, "utf8")).trim() || null;
  } catch {
    return null;
  }
}

function canConnect(host: string, port: number, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const timer = setTimeout(() => { socket.destroy(); resolve(false); }, timeoutMs);
    socket.once("connect", () => { clearTimeout(timer); socket.destroy(); resolve(true); });
    socket.once("error", () => { clearTimeout(timer); resolve(false); });
  });
}

type CheckPeer = { machineId: string, localAddresses: Array<string>, listenPort: number };

// The coordinator's local-check request: for each other machine, could this
// one read its nonce file, and which of its LAN addresses accepted a TCP
// connection (it holds its listen port while negotiating)?
async function runLocalCheck(roomId: string, peers: Array<CheckPeer>, dir: string) {
  const entries = await Promise.all(peers.map(async (peer) => {
    const [fileNonce, reachable] = await Promise.all([
      readNonce(rendezvousFilePath(roomId, peer.machineId, dir)),
      Promise.all(peer.localAddresses.slice(0, 16).map(async (address) => (
        await canConnect(address, peer.listenPort) ? address : null
      ))),
    ]);
    return [peer.machineId, { fileNonce, reachableAddress: reachable.find((a) => a !== null) ?? null }] as const;
  }));
  return Object.fromEntries(entries);
}

export function coordinatorSocketUrl(coordinatorUrl: string, roomId: string): string {
  const url = new URL(`rooms/${encodeURIComponent(roomId)}/ws`, coordinatorUrl.endsWith("/") ? coordinatorUrl : `${coordinatorUrl}/`);
  url.protocol = url.protocol === "https:" ? "wss:" : url.protocol === "http:" ? "ws:" : url.protocol;
  return url.toString();
}

// Resolves with this machine's role once every player in the room has
// registered. The placeholder listener is released before resolving, so the
// game can bind the port immediately after.
export async function negotiateDirectConnection(options: NegotiateOptions): Promise<NegotiatedConnection> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const dir = options.rendezvousDir ?? RENDEZVOUS_DIR;
  const nonceFile = rendezvousFilePath(options.roomId, options.machineId, dir);
  const localNonce = randomBytes(24).toString("hex");
  await mkdir(dir, { recursive: true });
  await writeFile(nonceFile, localNonce);
  let held = await holdPort(options.listenPort);
  const freePort = async () => { await releasePort(held); held = null; };
  try {
    const timestamp = Date.now();
    const unsigned = {
      roomId: options.roomId, machineId: options.machineId, listenPort: options.listenPort,
      localAddresses: options.localAddresses, localNonce, preferHost: options.preferHost, timestamp,
    };
    const signature = await options.sign(signedRegistration(unsigned));

    return await new Promise<NegotiatedConnection>((resolve, reject) => {
      const ws = new WebSocket(coordinatorSocketUrl(options.coordinatorUrl, options.roomId));
      let settled = false;
      // Signals from each peer, routed to that peer's tunnel (held until the
      // tunnel registers its handler).
      const signalHandlers = new Map<string, (signal: Signal) => void>();
      const heldSignals = new Map<string, Array<Signal>>();
      const signalsWith = (peerId: string): SignalChannel => ({
        send: (signal) => ws.send(JSON.stringify({ type: "signal", to: peerId, data: signal })),
        onSignal: (handler) => {
          signalHandlers.set(peerId, handler);
          for (const signal of heldSignals.get(peerId) ?? []) handler(signal);
          heldSignals.delete(peerId);
        },
      });
      const noTunnel = async () => {};
      const finish = (settle: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { ws.close(); } catch { /* already closed */ }
        settle();
      };
      const timer = setTimeout(() => finish(() => reject(
        new ConnectionFailedError(`Timed out after ${timeoutMs}ms waiting for the coordinator to pair the players (room ${options.roomId})`, "pairing")
      )), timeoutMs);

      ws.addEventListener("open", () => {
        ws.send(JSON.stringify({ type: "register", ...unsigned, signature }));
      });
      ws.addEventListener("message", (event) => {
        let message: {
          type?: string, message?: string, peers?: Array<CheckPeer>, from?: string, data?: Signal,
          webrtc?: WebRTCAssignment,
        } & Partial<NegotiatedRole>;
        try {
          message = JSON.parse(String(event.data));
        } catch {
          return finish(() => reject(new Error("The coordinator sent something unreadable")));
        }
        if (message.type === "local-check" && Array.isArray(message.peers)) {
          runLocalCheck(options.roomId, message.peers, dir)
            .then((results) => ws.send(JSON.stringify({ type: "local-check-result", results })))
            .catch(() => ws.send(JSON.stringify({ type: "local-check-result", results: {} })));
          return;
        }
        if (message.type === "signal" && typeof message.from === "string" && message.data) {
          const handler = signalHandlers.get(message.from);
          if (handler) handler(message.data);
          else heldSignals.set(message.from, [...(heldSignals.get(message.from) ?? []), message.data]);
          return;
        }
        if (message.type === "assigned" && (message.party === "host" || message.party === "client")) {
          const role: NegotiatedRole | null = message.party === "host" && typeof message.port === "number"
            ? { party: "host", port: message.port }
            : message.party === "client" && typeof message.hostIp === "string" && typeof message.port === "number"
              ? { party: "client", hostIp: message.hostIp, port: message.port, route: message.route ?? "unknown" }
              : null;
          if (!role) return finish(() => reject(new Error("The coordinator sent an unreadable assignment")));
          const webrtc = message.webrtc;
          // The game (or this side of the tunnel) needs the port now.
          freePort().then(async () => {
            if (!webrtc) return finish(() => resolve({ ...role, close: noTunnel }));
            const opened = await openTunnels(role, webrtc, signalsWith);
            finish(() => resolve({ ...role, close: () => opened.close() }));
          }).catch((e) => finish(() => reject(
            new ConnectionFailedError((e as Error).message, webrtc ? "webrtc" : "pairing")
          )));
          return;
        }
        finish(() => reject(new ConnectionFailedError(message.message ?? "The coordinator couldn't pair the players", "pairing")));
      });
      ws.addEventListener("error", () => finish(() => reject(
        new ConnectionFailedError(`Couldn't reach the game coordinator at ${options.coordinatorUrl}`, "coordinator")
      )));
      ws.addEventListener("close", () => finish(() => reject(
        new ConnectionFailedError("The game coordinator closed the connection before pairing the players", "coordinator")
      )));
    });
  } finally {
    await releasePort(held);
    await rm(nonceFile, { force: true });
  }
}

// The host opens one tunnel per client (each client's game connects
// through its own); a client opens one, to the host.
async function openTunnels(
  role: NegotiatedRole, assignment: WebRTCAssignment, signalsWith: (peerId: string) => SignalChannel,
): Promise<Tunnel> {
  if (role.party === "client" && "hostId" in assignment) {
    return openTunnelClient({ localPort: role.port, iceServers: assignment.iceServers, signals: signalsWith(assignment.hostId) });
  }
  if (role.party === "host" && "peers" in assignment) {
    const tunnels = await Promise.all(assignment.peers.map((peerId) => (
      openTunnelHost({ gamePort: role.port, iceServers: assignment.iceServers, signals: signalsWith(peerId) })
    )));
    return { close: async () => { await Promise.all(tunnels.map((t) => t.close())); } };
  }
  throw new Error("The coordinator sent a WebRTC assignment that doesn't fit this machine's role");
}
