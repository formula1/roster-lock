import { createServer, connect, Server } from "node:net";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MessageBridge } from "@roster-lock/utils";
import { Tunnel, TunnelClient, TunnelHost, createTunnelClient, createTunnelHost } from "./tunnel";
import { ConnectionFailedError } from "./errors";
import { getLocalNetworkAddresses } from "./localAddress";
import {
  Assignment, ConnectAuth, DIRECT_IP_PATH as PATH, ErrorEvent, GetOfferRequest, LocalCheckRequest, LocalCheckResults,
  OfferForAnswerRequest, OutgoingIceCandidate, RegisterRequest, RelayedIceCandidate, SendAnswerRequest,
  TunnelOpenEvent, HostPreference, coordinatorSocketUrl, signedConnection,
} from "@roster-lock/direct-ip-coordinator-types";

// Client half of the negotiating rendezvous (@roster-lock/direct-ip-
// coordinator-server, ../server). Unlike registerAsHost /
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
// The coordinator's wire protocol (MessageBridge over WebSocket) is
// @roster-lock/direct-ip-coordinator-types, shared with ../server (and
// ../tests runs the two against each other).

export type NegotiatedRole =
  | { party: "host", port: number }
  | { party: "client", hostIp: string, port: number, route: string };

// close() ends the tunnel, if one was opened - call it once the game exits.
// A no-op for a direct connection.
export type NegotiatedConnection = NegotiatedRole & { close(): Promise<void> };

type WebRTCAssignment = NonNullable<Assignment["webrtc"]>;

export type NegotiateOptions = {
  coordinatorUrl: string,
  roomId: string,
  machineId: string,
  listenPort: number,
  // This player's say in hosting - the coordinator still only picks a host
  // everyone can reach.
  hostPreference: HostPreference,
  // Signs the connection with this machine's per-match relay key (the
  // coordinator checks it against the key relay-server registered, and turns
  // away any connection that doesn't verify).
  sign: (payload: Record<string, unknown>) => Promise<string>,
  timeoutMs?: number,
  // Override for tests; defaults to <os tmpdir>/roster-lock-rendezvous.
  rendezvousDir?: string,
};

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

type CheckPeer = LocalCheckRequest["peers"][number];

// The coordinator's local-check request: for each other machine, could this
// one read its nonce file, and which of its LAN addresses accepted a TCP
// connection (it holds its listen port while negotiating)?
async function runLocalCheck(roomId: string, peers: Array<CheckPeer>, dir: string): Promise<LocalCheckResults> {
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

type Assigned = NegotiatedRole & { webrtc?: WebRTCAssignment };

function readAssignment(value: any): Assigned | null {
  const webrtc = value?.webrtc as WebRTCAssignment | undefined;
  if (value?.party === "host" && typeof value.port === "number") return { party: "host", port: value.port, webrtc };
  if (value?.party === "client" && typeof value.hostIp === "string" && typeof value.port === "number") {
    return { party: "client", hostIp: value.hostIp, port: value.port, route: value.route ?? "unknown", webrtc };
  }
  return null;
}

// Resolves with this machine's role once every player in the room has
// registered (and, for a tunnel, once it's open). The placeholder listener is
// released before resolving, so the game can bind the port immediately after.
export async function negotiateDirectConnection(options: NegotiateOptions): Promise<NegotiatedConnection> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const dir = options.rendezvousDir ?? RENDEZVOUS_DIR;
  const nonceFile = rendezvousFilePath(options.roomId, options.machineId, dir);
  const localNonce = randomBytes(24).toString("hex");
  // This machine's LAN addresses, for a same-network peer to try - read from
  // its own interfaces, never taken from the caller. Capped at the 16 the
  // coordinator accepts (Docker bridges and VPNs add up). Read before the
  // first await: ../tests stubs the interfaces around just this call.
  const localAddresses = getLocalNetworkAddresses().slice(0, 16);
  await mkdir(dir, { recursive: true });
  await writeFile(nonceFile, localNonce);
  let held = await holdPort(options.listenPort);
  const freePort = async () => { await releasePort(held); held = null; };
  // Tunnel ends by the other machine's id, once the coordinator starts one.
  const tunnels = new Map<string, TunnelClient | TunnelHost>();
  try {
    const timestamp = Date.now();
    const connectAuth: ConnectAuth = {
      machineId: options.machineId, timestamp,
      signature: await options.sign(signedConnection({ roomId: options.roomId, machineId: options.machineId, timestamp })),
    };

    return await new Promise<NegotiatedConnection>((resolve, reject) => {
      const ws = new WebSocket(coordinatorSocketUrl(options.coordinatorUrl, options.roomId, connectAuth));
      const bridge = new MessageBridge((message) => ws.send(JSON.stringify(message)));
      let settled = false;
      let assigned: Assigned | null = null;
      // Candidates from a machine whose tunnel this side hasn't made yet.
      const heldCandidates = new Map<string, Array<unknown>>();

      const finish = (settle: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { ws.close(); } catch { /* already closed */ }
        bridge.destroy();
        settle();
      };
      const fail = (error: Error) => finish(() => reject(error));
      const timer = setTimeout(() => fail(new ConnectionFailedError(
        `Timed out after ${timeoutMs}ms waiting for the coordinator to pair the players (room ${options.roomId})`, "pairing",
      )), timeoutMs);

      const tunnelOptions = (peerId: string) => ({
        iceServers: assigned!.webrtc!.iceServers,
        onCandidate: (candidate: unknown) => bridge.sendEvent(PATH.iceCandidate, { to: peerId, candidate } satisfies OutgoingIceCandidate),
      });
      const addTunnel = <T extends TunnelClient | TunnelHost>(peerId: string, tunnel: T): T => {
        tunnels.set(peerId, tunnel);
        // Each end reports each of its tunnels open; the coordinator is done
        // once every tunnel's two ends have. Sent before resolveWhenTunnelsOpen
        // closes the socket (its .then is registered after this one).
        tunnel.opened.then(() => bridge.sendEvent(PATH.tunnelOpen, { peerId } satisfies TunnelOpenEvent)).catch(() => {});
        for (const candidate of heldCandidates.get(peerId) ?? []) tunnel.addRemoteCandidate(candidate);
        heldCandidates.delete(peerId);
        tunnel.opened.catch((e) => fail(new ConnectionFailedError((e as Error).message, "webrtc")));
        return tunnel;
      };
      // Done once every tunnel this machine needs is open: a client has one,
      // to the host; a host has one per client.
      const resolveWhenTunnelsOpen = async (role: NegotiatedRole, expected: Array<string>) => {
        if (![...tunnels.keys()].every((id) => expected.includes(id)) || tunnels.size !== expected.length) return;
        const opened = await Promise.all([...tunnels.values()].map((tunnel) => tunnel.opened));
        finish(() => resolve({ ...role, close: async () => { await Promise.all(opened.map((t) => t.close())); } }));
      };

      bridge.onRequest(PATH.localCheck, async (value: Partial<LocalCheckRequest>): Promise<LocalCheckResults> => {
        try {
          return await runLocalCheck(options.roomId, Array.isArray(value?.peers) ? value.peers : [], dir);
        } catch {
          return {};
        }
      });
      bridge.onEvent(PATH.assigned, (value: unknown) => {
        const assignment = readAssignment(value);
        if (!assignment) return fail(new Error("The coordinator sent an unreadable assignment"));
        assigned = assignment;
        const { webrtc: _webrtc, ...role } = assignment;
        // The game (or this side of the tunnel) needs the port now.
        freePort().then(() => {
          // A tunnel resolves once open - see the webrtc requests below.
          if (!assignment.webrtc) finish(() => resolve({ ...role, close: async () => {} }));
        }).catch((e) => fail(new ConnectionFailedError((e as Error).message, "pairing")));
      });
      bridge.onEvent(PATH.error, (value: Partial<ErrorEvent>) => fail(
        new ConnectionFailedError(value?.message ?? "The coordinator couldn't pair the players", "pairing"),
      ));

      // The tunnel's signalling, driven by the coordinator: it asks this
      // machine's tunnel client for an offer, the host's tunnel for the
      // answer, then hands the answer back to the client.
      bridge.onRequest(PATH.getOffer, async (value: Partial<GetOfferRequest>): Promise<string> => {
        const webrtc = assigned?.webrtc;
        if (assigned?.party !== "client" || !webrtc || !("hostId" in webrtc) || value?.peerId !== webrtc.hostId) {
          throw new Error("Not this machine's tunnel to offer");
        }
        if (tunnels.has(webrtc.hostId)) throw new Error("Tunnel already offered");
        const role = assigned;
        const tunnel = addTunnel(webrtc.hostId, createTunnelClient({ ...tunnelOptions(webrtc.hostId), localPort: role.port }));
        tunnel.opened.then(() => resolveWhenTunnelsOpen(role, [webrtc.hostId])).catch(() => {});
        return await tunnel.createOffer();
      });
      bridge.onRequest(PATH.offerForAnswer, async (value: Partial<OfferForAnswerRequest>): Promise<string> => {
        const webrtc = assigned?.webrtc;
        const peerId = value?.peerId;
        if (assigned?.party !== "host" || !webrtc || !("peers" in webrtc) || !peerId || !webrtc.peers.includes(peerId)) {
          throw new Error("Not this machine's tunnel to answer");
        }
        if (typeof value.offer !== "string") throw new Error("Expected an offer");
        if (tunnels.has(peerId)) throw new Error("Tunnel already answered");
        const role = assigned;
        const tunnel = addTunnel(peerId, createTunnelHost({ ...tunnelOptions(peerId), gamePort: role.port }));
        tunnel.opened.then(() => resolveWhenTunnelsOpen(role, webrtc.peers)).catch(() => {});
        return await tunnel.answer(value.offer);
      });
      bridge.onRequest(PATH.sendAnswer, async (value: Partial<SendAnswerRequest>): Promise<null> => {
        const tunnel = value?.peerId ? tunnels.get(value.peerId) : undefined;
        if (!tunnel || !("acceptAnswer" in tunnel)) throw new Error("No offered tunnel to that machine");
        if (typeof value.answer !== "string") throw new Error("Expected an answer");
        await tunnel.acceptAnswer(value.answer);
        return null;
      });
      bridge.onEvent(PATH.iceCandidate, (value: Partial<RelayedIceCandidate>) => {
        if (typeof value?.from !== "string" || !value.candidate) return;
        const tunnel = tunnels.get(value.from);
        if (tunnel) tunnel.addRemoteCandidate(value.candidate);
        else heldCandidates.set(value.from, [...(heldCandidates.get(value.from) ?? []), value.candidate]);
      });

      ws.addEventListener("open", () => {
        bridge.sendRequest(PATH.register, {
          listenPort: options.listenPort, localAddresses,
          localNonce, hostPreference: options.hostPreference,
        } satisfies RegisterRequest).catch((e) => fail(new ConnectionFailedError(String((e as Error)?.message ?? e), "pairing")));
      });
      ws.addEventListener("message", (event) => {
        let message: unknown;
        try {
          message = JSON.parse(String(event.data));
        } catch {
          return fail(new Error("The coordinator sent something unreadable"));
        }
        bridge.handleMessage(message).catch(() => fail(new Error("The coordinator sent something unreadable")));
      });
      ws.addEventListener("error", () => fail(
        // A refused upgrade looks the same as an unreachable server here:
        // WebSocket doesn't expose the HTTP status. The coordinator refuses
        // (404) a room relay-server never told it about, or that's finished.
        new ConnectionFailedError(
          `Couldn't connect to the game coordinator at ${options.coordinatorUrl} - it's unreachable, or this match's room isn't open there`,
          "coordinator",
        ),
      ));
      ws.addEventListener("close", () => fail(
        new ConnectionFailedError("The game coordinator closed the connection before pairing the players", "coordinator"),
      ));
    });
  } catch (e) {
    await Promise.all([...tunnels.values()].map((tunnel) => tunnel.close().catch(() => {})));
    throw e;
  } finally {
    await releasePort(held);
    await rm(nonceFile, { force: true });
  }
}
