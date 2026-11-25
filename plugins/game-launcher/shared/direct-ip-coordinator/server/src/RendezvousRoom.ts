import { z } from "zod";
import { DurableObjectState, WebSocket } from "@cloudflare/workers-types";
import {
  DO_MESSAGE_BRIDGE, DO_TIMEOUTS, DOBridgeContext, DOBridgeListeners, SIGNATURE, uniqueId,
} from "@roster-lock/utils";
import { Env, RoomMachine } from "./types";
import { Assignment, IceServer, LocalChecks, Peer, planConnection, PlanOptions, ReachabilityProbe } from "./plan";
import {
  AssignedEvent, ConnectAuth, DIRECT_IP_PATH as PATH, ErrorEvent, GetOfferRequest, LocalCheckRequest,
  OfferForAnswerRequest, RegisterRequest, RelayedIceCandidate, SendAnswerRequest, readConnectAuth, signedConnection,
} from "@roster-lock/direct-ip-coordinator-types";
import { probeTcp } from "./probe";

type PublicKey = Parameters<typeof SIGNATURE.ASYMMETRIC.verifySignature>[0];
// The functions the bridge may call back (listeners()); a FnRef naming
// anything else doesn't compile.
type RoomListener =
  | "register" | "iceCandidate" | "checkResults" | "checkFailed"
  | "offer" | "answer" | "answerDelivered" | "tunnelFailed";
type BridgeCtx = DOBridgeContext<WebSocket, RoomListener>;

const MACHINES_KEY = "machines";
const PHASE_KEY = "phase";
const PEERS_KEY = "peers";
// The machine every tunnel ends at - ICE candidates are only relayed to or
// from it.
const TUNNEL_HOST_KEY = "tunnel-host";
// One key per machine, so answers arriving together can't overwrite each other.
const CHECKS_PREFIX = "checks:";
// How long the room waits, from relay-server's webhook, for every player to
// connect and register before giving up.
const WAIT_FOR_PEERS_MS = 90 * 1000;
const MAX_CLOCK_SKEW_MS = 60 * 1000;
// How long peers get to read each other's temp files and try each other's
// LAN addresses (the local-check request's timeout). A peer that doesn't
// answer in time just reached nobody.
const LOCAL_CHECK_TIMEOUT_MS = 8 * 1000;
// How long a peer gets to answer each tunnel signalling request.
const WEBRTC_STEP_TIMEOUT_MS = 20 * 1000;
// How long WebRTC peers get to finish signalling (SDP/ICE) through the room.
const WEBRTC_SIGNALLING_MS = 60 * 1000;
// The room's own timeout (DO_TIMEOUTS) - what it means depends on the phase.
const DEADLINE = "deadline";
const WS_OPEN = 1;
export const DEFAULT_ICE_SERVERS = "stun:stun.cloudflare.com:3478,stun:stun.l.google.com:19302";

export function iceServers(env: Pick<Env, "ICE_SERVERS">): Array<IceServer> {
  return (env.ICE_SERVERS ?? DEFAULT_ICE_SERVERS)
    .split(",").map((url) => url.trim()).filter(Boolean).map((urls) => ({ urls }));
}

// The tunnel is always offered as the last resort: traffic goes player to
// player, this worker only relays signalling, so it costs next to nothing.
export function webrtcOptions(env: Pick<Env, "ICE_SERVERS">): PlanOptions {
  return { webrtc: { iceServers: iceServers(env) } };
}

const registerCaster = z.object({
  listenPort: z.number().int().min(1).max(65535),
  localAddresses: z.array(z.string().max(64)).max(16),
  localNonce: z.string().min(16).max(128),
  preferHost: z.boolean(),
}).strict();

const checkResultsCaster = z.record(z.string(), z.object({
  fileNonce: z.string().max(128).nullable(),
  reachableAddress: z.string().max(64).nullable(),
}).strict());

const iceCandidateCaster = z.object({ to: z.string(), candidate: z.unknown() }).strict();

// An SDP blob, as a peer returns it from get-offer / offer-for-answer.
const sdpCaster = z.string().min(1).max(64 * 1024);

// waiting   - webhook received; players connecting/registering; deadline =
//             give up on stragglers
// checking  - local-check round sent; each request times out on its own
// planning  - working out the plan (in progress, never across a hibernation)
// relaying  - WebRTC assigned, signalling the tunnels; deadline = close
//             everything
// Once finished or failed, the room deletes everything - a player arriving
// after that finds no machine list and is turned away.
type Phase = "waiting" | "checking" | "planning" | "relaying";

// Everything the room knows about one socket, kept on the socket itself
// (serializeAttachment) so it survives hibernation. Attachments are capped
// at 2KB; a registration too big for that is rejected (serializeAttachment
// throws), which no real one comes near.
type SocketInfo = {
  roomId: string,
  publicIp: string,
  // Proven when the socket connected (ConnectAuth) - only machines in the
  // match ever get a socket accepted, so whatever arrives on it is theirs.
  machineId: string,
  // This connection's id - the bridge's socket id. Not the machine id: a
  // machine that reconnects gets a new one, so the old socket's late close
  // can't take the new socket's routes with it.
  connectionId: string,
  // The register request, once received.
  registration: RegisterRequest | null,
};

// One tunnel's two ends, carried as the args of its signalling requests'
// resolve/reject refs.
type TunnelPair = { offerer: string, answerer: string };

// One relay room's rendezvous. relay-server's room-complete webhook says
// which machines (and public keys) to expect; it lands before any player is
// told everyone's downloads finished, so before any of them connect. Each
// player connects (WebSocket) with a signature proving it's one of those
// machines - nobody else gets in - and registers. Once every machine has,
// the room runs a local-check round, plans the connection (plan.ts), sends
// each player its role, signals any tunnel, and deletes itself. The wire
// protocol is MessageBridge - see @roster-lock/direct-ip-coordinator-types.
//
// Hibernatable sockets: the object can be evicted between any two events,
// so nothing lives only in memory. The phase, machine list and planned peers
// are in storage; each socket's registration is its attachment; each
// socket's routes and pending requests are DO_MESSAGE_BRIDGE's, in storage,
// naming the functions in listeners(); every timeout (the room's deadline,
// each request's expiry) is a DO_TIMEOUTS entry on the one alarm.
// `phase`/`machines` here are just a cache.
export class RendezvousRoom {
  private phase: Phase = "waiting";
  private machines: Array<RoomMachine> | null = null;
  private loading: Promise<void> | null = null;

  constructor(
    private state: DurableObjectState,
    private env: Env,
    private probe: ReachabilityProbe = (peer) => probeTcp(peer.publicIp, peer.listenPort),
  ) {}

  // Every function the bridge may call, by the fnId stored in its routes and
  // pending requests.
  private listeners(): DOBridgeListeners<WebSocket, RoomListener> {
    return {
      register: (value, _args, ctx) => this.onRegister(ctx, value),
      iceCandidate: (value, _args, ctx) => this.onIceCandidate(ctx, value),
      checkResults: (value, _args, ctx) => this.onCheckResults(ctx, value),
      checkFailed: (_error, _args, ctx) => this.onCheckResults(ctx, null),
      offer: (value, pair: TunnelPair) => this.onOffer(pair, value),
      answer: (value, pair: TunnelPair) => this.onAnswer(pair, value),
      answerDelivered: () => {},
      tunnelFailed: (error: string, pair: TunnelPair) => this.tunnelFailed(pair, error),
    };
  }

  private bridge(ws: WebSocket): BridgeCtx {
    return { storage: this.state.storage, ws, socketId: getInfo(ws)?.connectionId ?? "unknown", listeners: this.listeners() };
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const roomId = url.searchParams.get("roomId") ?? "";

    if (request.method === "POST" && url.pathname === "/machines") {
      const { machines } = await request.json() as { machines: Array<RoomMachine> };
      await this.setMachines(machines);
      return Response.json({ ok: true });
    }
    if (request.method === "POST" && url.pathname === "/failure") {
      const { reason } = await request.json() as { reason: string };
      await this.load();
      if (this.machines) await this.fail(`The match couldn't start: ${reason}`);
      return Response.json({ ok: true });
    }
    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 400 });
      // The Workers runtime global - only described by workers-types.
      const pair = new (globalThis as unknown as { WebSocketPair: new () => unknown }).WebSocketPair() as { 0: WebSocket, 1: WebSocket };
      await this.acceptPeer(pair[1], roomId, request.headers.get("X-Peer-Ip") ?? "unknown", readConnectAuth(url.searchParams));
      return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
    }
    return new Response("Not found", { status: 404 });
  }

  // Split from fetch so tests can hand in a fake socket. A peer that fails
  // authentication is still accepted - plainly, not into the room - just
  // long enough to be sent an "error" event saying why.
  async acceptPeer(ws: WebSocket, roomId: string, publicIp: string, auth: ConnectAuth | null): Promise<void> {
    let machineId: string;
    try {
      machineId = await this.authenticate(roomId, auth);
    } catch (error) {
      ws.accept();
      sendError(ws, (error as Error).message);
      ws.close(1008, "rejected");
      return;
    }
    // A machine that reconnected replaces its old socket.
    for (const other of this.sockets()) {
      if (getInfo(other)?.machineId === machineId) other.close(1000, "replaced");
    }
    this.state.acceptWebSocket(ws);
    setInfo(ws, { roomId, publicIp, machineId, connectionId: uniqueId(), registration: null });
    // A new socket can only register; ICE is routed once it's in a tunnel.
    await DO_MESSAGE_BRIDGE.onRequest(this.bridge(ws), PATH.register, { fnId: "register" });
  }

  private async authenticate(roomId: string, auth: ConnectAuth | null): Promise<string> {
    if (!auth) throw new Error("Missing connection signature");
    await this.load();
    // No machine list: relay-server never told this coordinator about the
    // room, or it already finished.
    if (!this.machines) throw new Error("This room isn't open");
    if (this.phase !== "waiting") throw new Error("This match's connection was already arranged");
    const machine = this.machines.find((m) => m.machineId === auth.machineId);
    if (!machine) throw new Error("This machine isn't part of the match");
    if (Math.abs(Date.now() - auth.timestamp) > MAX_CLOCK_SKEW_MS) {
      throw new Error("Connection signature is too old - check this computer's clock");
    }
    const valid = await SIGNATURE.ASYMMETRIC.verifySignature(
      machine.publicKey as PublicKey, auth.signature,
      signedConnection({ roomId, machineId: machine.machineId, timestamp: auth.timestamp }),
    );
    if (!valid) throw new Error("Connection signature didn't verify");
    return machine.machineId;
  }

  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    if (!getInfo(ws)) return;
    await this.load();
    await DO_MESSAGE_BRIDGE.handleMessage(this.bridge(ws), data);
  }

  // A socket that closes drops out of getWebSockets(), and with it its
  // registration. Its pending requests are rejected ("Connection closed").
  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try { ws.close(code, reason); } catch { /* already closed */ }
    await this.closed(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try { ws.close(1011, "error"); } catch { /* already closed */ }
    await this.closed(ws);
  }

  private async closed(ws: WebSocket): Promise<void> {
    await this.load();
    if (!this.machines) return;
    await DO_MESSAGE_BRIDGE.deleteSocket(this.bridge(ws));
    // Tunnelling peers close their sockets once connected; the last one to
    // go ends the room.
    if (this.phase === "relaying" && this.sockets().length === 0) await this.finish();
  }

  async setMachines(machines: Array<RoomMachine>): Promise<void> {
    await this.load();
    if (this.phase !== "waiting") return;
    this.machines = machines;
    await this.state.storage.put(MACHINES_KEY, machines);
    if (!(await DO_TIMEOUTS.get(this.state.storage, DEADLINE))) {
      await DO_TIMEOUTS.add(this.state.storage, [{ id: DEADLINE, offset: WAIT_FOR_PEERS_MS, fn: { fnId: DEADLINE } }]);
    }
  }

  async alarm(): Promise<void> {
    await this.load();
    const due = await DO_TIMEOUTS.takeDue(this.state.storage);
    const mine = await DO_MESSAGE_BRIDGE.handleTimeouts({
      storage: this.state.storage,
      sockets: this.sockets(),
      socketId: (ws) => getInfo(ws)?.connectionId ?? "unknown",
      listeners: this.listeners(),
    }, due);
    for (const timeout of mine) {
      if (timeout.fn.fnId === DEADLINE) await this.onDeadline();
    }
  }

  private async onDeadline(): Promise<void> {
    switch (this.phase) {
      case "waiting":
        await this.fail("The other player didn't connect in time");
        return;
      case "relaying":
        for (const ws of this.sockets()) ws.close(1000, "done");
        await this.finish();
        return;
      case "checking":
      case "planning":
        return;
    }
  }

  private load(): Promise<void> {
    this.loading ??= (async () => {
      this.phase = (await this.state.storage.get<Phase>(PHASE_KEY)) ?? "waiting";
      this.machines = (await this.state.storage.get<Array<RoomMachine>>(MACHINES_KEY)) ?? null;
    })();
    return this.loading;
  }

  private async setPhase(phase: Phase): Promise<void> {
    this.phase = phase;
    await this.state.storage.put(PHASE_KEY, phase);
  }

  private sockets(): Array<WebSocket> {
    return this.state.getWebSockets().filter((ws) => ws.readyState === WS_OPEN);
  }

  // Sockets that have registered, by machine.
  private registered(): Map<string, BridgeCtx> {
    const byMachine = new Map<string, BridgeCtx>();
    for (const ws of this.sockets()) {
      const info = getInfo(ws);
      if (info?.registration) byMachine.set(info.machineId, this.bridge(ws));
    }
    return byMachine;
  }

  private async onRegister(ctx: BridgeCtx, value: unknown): Promise<null> {
    if (this.phase !== "waiting") throw new Error("This match's connection was already arranged");
    const parsed = registerCaster.safeParse(value);
    if (!parsed.success) throw new Error("Expected a registration");
    setInfo(ctx.ws, { ...getInfo(ctx.ws)!, registration: parsed.data });
    await this.maybeStartChecks();
    return null;
  }

  // Every machine checks every other one, in parallel. The round ends when
  // everyone has answered, closed, or timed out (all reach onCheckResults).
  private async maybeStartChecks(): Promise<void> {
    if (this.phase !== "waiting" || !this.machines) return;
    const registered = this.registered();
    if (!this.machines.every((machine) => registered.has(machine.machineId))) return;

    const peers: Array<Peer> = this.machines.map((machine) => {
      const { registration, publicIp } = getInfo(registered.get(machine.machineId)!.ws)!;
      return { machineId: machine.machineId, publicIp, ...registration! };
    });
    await this.setPhase("checking");
    await this.state.storage.put(PEERS_KEY, peers);
    await DO_TIMEOUTS.cancel(this.state.storage, [DEADLINE]);
    for (const [machineId, ctx] of registered) {
      const request: LocalCheckRequest = {
        peers: peers
          .filter((peer) => peer.machineId !== machineId)
          .map(({ machineId: id, localAddresses, listenPort }) => ({ machineId: id, localAddresses, listenPort })),
      };
      await DO_MESSAGE_BRIDGE.sendRequest(ctx, PATH.localCheck, request, {
        resolve: { fnId: "checkResults" }, reject: { fnId: "checkFailed" }, timeoutMs: LOCAL_CHECK_TIMEOUT_MS,
      });
    }
  }

  // A peer that failed its check, closed or timed out (value null) just
  // reached nobody.
  private async onCheckResults(ctx: BridgeCtx, value: unknown): Promise<void> {
    if (this.phase !== "checking") return;
    const parsed = value === null ? null : checkResultsCaster.safeParse(value);
    await this.state.storage.put(CHECKS_PREFIX + machineOf(ctx), parsed?.success ? parsed.data : {});
    const checks = await this.storedChecks();
    if ([...this.registered().keys()].every((machineId) => machineId in checks)) await this.plan();
  }

  private async plan(): Promise<void> {
    if (this.phase !== "checking") return;
    // setPhase updates this.phase before its first await, so a second call
    // can't get past the check above.
    await this.setPhase("planning");
    const peers = (await this.state.storage.get<Array<Peer>>(PEERS_KEY)) ?? [];
    const checks = await this.storedChecks();

    const plan = await planConnection(peers, checks, this.probe, webrtcOptions(this.env));
    const registered = this.registered();
    if (!plan.ok) return this.fail(plan.reason);

    for (const [machineId, ctx] of registered) {
      DO_MESSAGE_BRIDGE.sendEvent(ctx, PATH.assigned, plan.assignments[machineId] satisfies AssignedEvent);
    }
    const tunnelHost = Object.entries(plan.assignments)
      .find((entry): entry is [string, Assignment & { party: "host" }] => entry[1].party === "host" && !!entry[1].webrtc);
    if (!tunnelHost) {
      for (const ctx of registered.values()) ctx.ws.close(1000, "done");
      return this.finish();
    }

    // WebRTC peers still need to signal through this room; they close their
    // own sockets once connected (or the deadline does).
    const [hostId, host] = tunnelHost;
    await this.state.storage.put(TUNNEL_HOST_KEY, hostId);
    await this.setPhase("relaying");
    await DO_TIMEOUTS.add(this.state.storage, [{ id: DEADLINE, offset: WEBRTC_SIGNALLING_MS, fn: { fnId: DEADLINE } }]);
    // Only the tunnel's ends take ICE candidates.
    for (const machineId of [hostId, ...host.webrtc!.peers]) {
      const ctx = registered.get(machineId);
      if (ctx) await DO_MESSAGE_BRIDGE.onEvent(ctx, PATH.iceCandidate, { fnId: "iceCandidate" });
    }
    for (const clientId of host.webrtc!.peers) {
      const pair: TunnelPair = { offerer: clientId, answerer: hostId };
      const client = registered.get(clientId);
      if (!client) {
        this.tunnelFailed(pair, "The other player disconnected");
        continue;
      }
      await DO_MESSAGE_BRIDGE.sendRequest(client, PATH.getOffer, { peerId: hostId } satisfies GetOfferRequest, {
        resolve: { fnId: "offer", args: pair }, reject: { fnId: "tunnelFailed", args: pair }, timeoutMs: WEBRTC_STEP_TIMEOUT_MS,
      });
    }
  }

  // Tunnel signalling, step 2: the client's offer goes to the host to answer.
  private async onOffer(pair: TunnelPair, value: unknown): Promise<void> {
    if (this.phase !== "relaying") return;
    const offer = sdpCaster.safeParse(value);
    if (!offer.success) return this.tunnelFailed(pair, "unreadable offer");
    const host = this.registered().get(pair.answerer);
    if (!host) return this.tunnelFailed(pair, "The other player disconnected");
    await DO_MESSAGE_BRIDGE.sendRequest(
      host, PATH.offerForAnswer, { peerId: pair.offerer, offer: offer.data } satisfies OfferForAnswerRequest,
      { resolve: { fnId: "answer", args: pair }, reject: { fnId: "tunnelFailed", args: pair }, timeoutMs: WEBRTC_STEP_TIMEOUT_MS },
    );
  }

  // Step 3: the host's answer goes back to the client. After that,
  // signalling's done; ICE (still trickling) and the peers do the rest.
  private async onAnswer(pair: TunnelPair, value: unknown): Promise<void> {
    if (this.phase !== "relaying") return;
    const answer = sdpCaster.safeParse(value);
    if (!answer.success) return this.tunnelFailed(pair, "unreadable answer");
    const client = this.registered().get(pair.offerer);
    if (!client) return this.tunnelFailed(pair, "The other player disconnected");
    await DO_MESSAGE_BRIDGE.sendRequest(
      client, PATH.sendAnswer, { peerId: pair.answerer, answer: answer.data } satisfies SendAnswerRequest,
      { resolve: { fnId: "answerDelivered" }, reject: { fnId: "tunnelFailed", args: pair }, timeoutMs: WEBRTC_STEP_TIMEOUT_MS },
    );
  }

  private tunnelFailed(pair: TunnelPair, reason: string): void {
    if (this.phase !== "relaying") return;
    const registered = this.registered();
    for (const machineId of [pair.offerer, pair.answerer]) {
      const ctx = registered.get(machineId);
      if (ctx) DO_MESSAGE_BRIDGE.sendEvent(ctx, PATH.error, { message: `Couldn't set up the peer-to-peer tunnel: ${reason}` } satisfies ErrorEvent);
    }
  }

  // Trickled ICE candidates, relayed between a tunnel's two ends only - every
  // tunnel has the tunnel host at one end. Only routed on tunnel sockets.
  private async onIceCandidate(ctx: BridgeCtx, value: unknown): Promise<void> {
    const parsed = iceCandidateCaster.safeParse(value);
    if (!parsed.success) return;
    const hostId = await this.state.storage.get<string>(TUNNEL_HOST_KEY);
    const from = machineOf(ctx);
    if (from !== hostId && parsed.data.to !== hostId) return;
    const to = this.registered().get(parsed.data.to);
    if (!to || parsed.data.to === from) return;
    try {
      DO_MESSAGE_BRIDGE.sendEvent(to, PATH.iceCandidate, { from, candidate: parsed.data.candidate } satisfies RelayedIceCandidate);
    } catch { /* closed */ }
  }

  private async storedChecks(): Promise<LocalChecks> {
    const stored = await this.state.storage.list<LocalChecks[string]>({ prefix: CHECKS_PREFIX });
    return Object.fromEntries([...stored].map(([key, value]) => [key.slice(CHECKS_PREFIX.length), value]));
  }

  private async fail(message: string): Promise<void> {
    for (const ws of this.sockets()) {
      sendError(ws, message);
      ws.close(1000, "failed");
    }
    await this.finish();
  }

  // Forgets the room entirely - deleteAll takes every timeout, route and
  // pending request with it, but not the alarm itself.
  private async finish(): Promise<void> {
    await this.state.storage.deleteAll();
    await this.state.storage.deleteAlarm();
    this.phase = "waiting";
    this.machines = null;
    this.loading = null;
  }
}

function getInfo(ws: WebSocket): SocketInfo | null {
  return ws.deserializeAttachment() as SocketInfo | null;
}

function machineOf(ctx: BridgeCtx): string {
  return getInfo(ctx.ws)!.machineId;
}

function setInfo(ws: WebSocket, info: SocketInfo): void {
  ws.serializeAttachment(info);
}

// A MessageBridge "error" event, sent raw - also to sockets that never
// joined the room (and so have no routes).
function sendError(ws: WebSocket, message: string): void {
  try {
    ws.send(JSON.stringify({ messageType: "event", path: PATH.error, value: { message } satisfies ErrorEvent }));
  } catch {
    // Already closed - nothing to tell.
  }
}
