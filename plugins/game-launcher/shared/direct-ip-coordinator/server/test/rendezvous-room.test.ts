import { describe, it, expect, vi } from "vitest";
import { MessageBridge, SIGNATURE } from "@roster-lock/utils";
import { RendezvousRoom } from "../src/RendezvousRoom";
import { ConnectAuth, RegisterRequest, signedConnection } from "@roster-lock/direct-ip-coordinator-types";
import { ReachabilityProbe } from "../src/plan";

type PrivateKey = Parameters<typeof SIGNATURE.ASYMMETRIC.createSignature>[0];

class FakeStorage {
  data = new Map<string, unknown>();
  alarmAt: number | null = null;
  // structuredClone, like the real storage: nothing shared by reference.
  async get<T>(key: string) { return structuredClone(this.data.get(key)) as T | undefined; }
  async put(key: string, value: unknown) { this.data.set(key, structuredClone(value)); }
  async delete(keys: Array<string>) { for (const key of keys) this.data.delete(key); }
  async list<T>({ prefix }: { prefix: string }) {
    return new Map([...this.data].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key, structuredClone(value) as T]));
  }
  async deleteAll() { this.data.clear(); }
  async getAlarm() { return this.alarmAt; }
  async setAlarm(at: number) { this.alarmAt = at; }
  async deleteAlarm() { this.alarmAt = null; }
}

// The hibernation half of DurableObjectState. `room` is whichever instance
// the runtime would deliver socket events to - tests swap it to simulate
// the object being evicted and woken.
class FakeState {
  storage = new FakeStorage();
  room: RendezvousRoom | null = null;
  private accepted: Array<FakeSocket> = [];
  acceptWebSocket(ws: FakeSocket) {
    ws.state = this;
    this.accepted.push(ws);
  }
  getWebSockets() { return this.accepted.filter((ws) => ws.readyState !== 3); }
}

// Answers the coordinator's local-check request with whatever `check`
// returns for each machine it's asked about (default: found nothing).
type CheckAnswer = (machineId: string) => { fileNonce: string | null, reachableAddress: string | null };

// One match-agent's end of the socket: a real MessageBridge, as negotiate.ts
// uses. Records the events it gets; answers local checks; tunnel requests
// are answered by `tunnel` (default: refuse).
class FakeSocket {
  events: Array<{ path: string, value: any }> = [];
  closed: { code: number, reason: string } | null = null;
  readyState = 1;
  state: FakeState | null = null;
  bridge: MessageBridge;
  tunnel: Record<string, (value: any) => unknown> = {};
  private attachment: string | null = null;

  constructor(check: CheckAnswer | "never" = () => ({ fileNonce: null, reachableAddress: null })) {
    this.bridge = new MessageBridge((message) => {
      queueMicrotask(() => this.state?.room?.webSocketMessage(this as any, JSON.stringify(message)));
    });
    for (const path of ["assigned", "error", "ice-candidate"]) {
      this.bridge.onEvent(path, (value) => { this.events.push({ path, value }); });
    }
    this.bridge.onRequest("local-check", (value: { peers: Array<{ machineId: string }> }) => {
      if (check === "never") return new Promise(() => {});
      return Object.fromEntries(value.peers.map((p) => [p.machineId, check(p.machineId)]));
    });
    for (const path of ["get-offer", "offer-for-answer", "send-answer"]) {
      this.bridge.onRequest(path, (value) => {
        const handler = this.tunnel[path];
        if (!handler) throw new Error(`no ${path} here`);
        return handler(value);
      });
    }
  }
  accept() { /* a plain, non-room socket - only used to turn a peer away */ }
  serializeAttachment(value: unknown) {
    const json = JSON.stringify(value);
    if (json.length > 2048) throw new Error("attachment too large");
    this.attachment = json;
  }
  deserializeAttachment() { return this.attachment === null ? null : JSON.parse(this.attachment); }
  send(data: string) {
    if (this.readyState === 3) throw new Error("closed");
    this.bridge.handleMessage(JSON.parse(data)).catch(() => {});
  }
  close(code: number, reason: string) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.closed = { code, reason };
  }
  register(registration: RegisterRequest) {
    return this.bridge.sendRequest("register", registration);
  }
  // What the room sent, as [path, value] in order.
  get received() { return this.events.map(({ path, value }) => [path, value]); }
}

const ROOM = "relay-room-1";

function registration(overrides: Partial<RegisterRequest> = {}): RegisterRequest {
  return { listenPort: 7000, localAddresses: [], localNonce: "nonce-0123456789abcdef", hostPreference: "Willing to Host", ...overrides };
}

async function machine(machineId: string) {
  const keys = await SIGNATURE.ASYMMETRIC.generateKeyPair();
  return {
    machine: { machineId, publicKey: keys.publicVerificationKey, displayName: machineId, playerCount: 1 },
    async auth(overrides: Partial<ConnectAuth> = {}): Promise<ConnectAuth> {
      const timestamp = overrides.timestamp ?? Date.now();
      const signature = await SIGNATURE.ASYMMETRIC.createSignature(
        keys.privateSigningKey as PrivateKey, signedConnection({ roomId: ROOM, machineId, timestamp }),
      );
      return { machineId, timestamp, signature, ...overrides };
    },
  };
}

type Machine = Awaited<ReturnType<typeof machine>>;

function makeRoom(probe: ReachabilityProbe = async () => false, env: Record<string, string> = {}) {
  const state = new FakeState();
  const wake = () => (state.room = new RendezvousRoom(state as any, env as any, probe));
  wake();
  // Calls go to whichever instance is current, like the runtime's stub.
  return {
    state,
    wake,
    setMachines: (machines: Parameters<RendezvousRoom["setMachines"]>[0]) => state.room!.setMachines(machines),
    acceptPeer: (ws: FakeSocket, publicIp: string, auth: ConnectAuth | null) => state.room!.acceptPeer(ws as any, ROOM, publicIp, auth),
    // Connects as `who`, signed properly.
    connect: async (who: Machine, ws: FakeSocket, publicIp: string) => state.room!.acceptPeer(ws as any, ROOM, publicIp, await who.auth()),
    // Fires the alarm as the runtime does: once its time has come, on the
    // current instance.
    alarm: async () => {
      expect(state.storage.alarmAt).not.toBeNull();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(state.storage.alarmAt!);
      try { await state.room!.alarm(); } finally { vi.useRealTimers(); }
    },
  };
}

// Two machines in an announced room, connected; `register` registers both.
async function pair(options: {
  probe?: ReachabilityProbe, env?: Record<string, string>, ips?: [string, string],
  checkA?: CheckAnswer | "never", checkB?: CheckAnswer | "never",
} = {}) {
  const room = makeRoom(options.probe, options.env);
  const a = await machine("a");
  const b = await machine("b");
  await room.setMachines([a.machine, b.machine]);
  const wsA = new FakeSocket(options.checkA);
  const wsB = new FakeSocket(options.checkB);
  const [ipA, ipB] = options.ips ?? ["203.0.113.1", "198.51.100.7"];
  await room.connect(a, wsA, ipA);
  await room.connect(b, wsB, ipB);
  return { room, a, b, wsA, wsB };
}

describe("RendezvousRoom", () => {
  it("assigns roles once every expected machine has registered", async () => {
    const { wsA, wsB } = await pair({ probe: async () => true });
    expect(await wsA.register(registration({ hostPreference: "Likes Hosting" }))).toBeNull();
    await wsB.register(registration());

    await vi.waitFor(() => {
      expect(wsA.received).toEqual([["assigned", { party: "host", port: 7000 }]]);
      expect(wsB.received).toEqual([["assigned", { party: "client", hostIp: "203.0.113.1", port: 7000, route: "internet" }]]);
    });
    expect(wsA.closed?.code).toBe(1000);
  });

  it("uses a LAN address when one machine reached the other's", async () => {
    const { wsA, wsB } = await pair({
      ips: ["203.0.113.1", "203.0.113.1"],
      // b can reach a's LAN address.
      checkB: (id) => ({ fileNonce: null, reachableAddress: id === "a" ? "192.168.1.5" : null }),
    });
    await wsA.register(registration({ localAddresses: ["192.168.1.5"], hostPreference: "Likes Hosting" }));
    await wsB.register(registration({ localAddresses: ["192.168.1.9"] }));
    await vi.waitFor(() => {
      expect(wsB.received).toEqual([["assigned", { party: "client", hostIp: "192.168.1.5", port: 7000, route: "same-network" }]]);
    });
  });

  it("uses localhost only when the other machine read this one's temp file", async () => {
    const { wsA, wsB } = await pair({
      ips: ["203.0.113.1", "203.0.113.1"],
      checkB: (id) => ({ fileNonce: id === "a" ? "nonce-a-0123456789" : null, reachableAddress: null }),
    });
    await wsA.register(registration({ localNonce: "nonce-a-0123456789", hostPreference: "Likes Hosting" }));
    await wsB.register(registration());
    await vi.waitFor(() => {
      expect(wsB.received).toEqual([["assigned", { party: "client", hostIp: "127.0.0.1", port: 7000, route: "same-computer" }]]);
    });
  });

  it("doesn't treat a shared public IP alone as one network", async () => {
    const { wsA, wsB } = await pair({ ips: ["203.0.113.1", "203.0.113.1"] });
    await wsA.register(registration({ localAddresses: ["192.168.1.5"] }));
    await wsB.register(registration({ localAddresses: ["192.168.1.5"] }));
    // Neither proved it could reach the other, and nobody is reachable from
    // the internet - so it's the tunnel, not a LAN address.
    await vi.waitFor(() => expect(wsB.events[0]).toMatchObject({ path: "assigned", value: { route: "webrtc" } }));
  });

  it("rejects a malformed registration", async () => {
    const { wsA } = await pair();
    await expect(wsA.bridge.sendRequest("register", { listenPort: "x" })).rejects.toBeDefined();
  });

  describe("connecting", () => {
    async function openRoom() {
      const room = makeRoom();
      const a = await machine("a");
      await room.setMachines([a.machine, (await machine("b")).machine]);
      return { room, a };
    }

    async function expectTurnedAway(ws: FakeSocket, reason: RegExp) {
      await vi.waitFor(() => expect(ws.received).toEqual([["error", { message: expect.stringMatching(reason) }]]));
      expect(ws.closed?.code).toBe(1008);
    }

    it("turns away a connection with no signature", async () => {
      const { room } = await openRoom();
      const ws = new FakeSocket();
      await room.acceptPeer(ws, "203.0.113.1", null);
      await expectTurnedAway(ws, /Missing connection signature/);
      expect(room.state.getWebSockets()).toEqual([]);
    });

    it("turns away a connection signed with the wrong key", async () => {
      const { room } = await openRoom();
      const ws = new FakeSocket();
      await room.connect(await machine("a"), ws, "203.0.113.1");
      await expectTurnedAway(ws, /signature didn't verify/);
      expect(room.state.getWebSockets()).toEqual([]);
    });

    it("turns away a machine that isn't in the match", async () => {
      const { room } = await openRoom();
      const ws = new FakeSocket();
      await room.connect(await machine("z"), ws, "203.0.113.1");
      await expectTurnedAway(ws, /isn't part of the match/);
    });

    it("turns away a stale connection signature", async () => {
      const { room, a } = await openRoom();
      const ws = new FakeSocket();
      await room.acceptPeer(ws, "203.0.113.1", await a.auth({ timestamp: Date.now() - 5 * 60 * 1000 }));
      await expectTurnedAway(ws, /too old/);
    });

    it("refuses the upgrade (404) for a room relay-server never announced", async () => {
      const room = makeRoom();
      const response = await room.state.room!.fetch(new Request(`https://rendezvous/ws?roomId=${ROOM}`, {
        headers: { Upgrade: "websocket" },
      }));
      expect(response.status).toBe(404);
      expect(room.state.storage.data.size).toBe(0);
      expect(room.state.getWebSockets()).toEqual([]);
    });

    it("turns away anyone - and stores nothing - for a room relay-server never announced, past the upgrade", async () => {
      const room = makeRoom();
      const ws = new FakeSocket();
      await room.connect(await machine("a"), ws, "203.0.113.1");
      await expectTurnedAway(ws, /isn't open/);
      expect(room.state.storage.data.size).toBe(0);
      expect(room.state.storage.alarmAt).toBeNull();
    });

    it("replaces a machine's old socket when it reconnects", async () => {
      const { room, a } = await openRoom();
      const first = new FakeSocket();
      const second = new FakeSocket();
      await room.connect(a, first, "203.0.113.1");
      await room.connect(a, second, "203.0.113.1");
      expect(first.closed?.reason).toBe("replaced");
      expect(room.state.getWebSockets()).toEqual([second]);
      // The old socket's close arrives after the new one connected, and
      // mustn't take the new socket's routes with it.
      await room.state.room!.webSocketClose(first as any, 1000, "replaced");
      expect(await second.register(registration())).toBeNull();
    });
  });

  it("gives up on players still waiting when the alarm fires, and forgets the room", async () => {
    const room = makeRoom();
    const a = await machine("a");
    await room.setMachines([a.machine, (await machine("b")).machine]);
    const ws = new FakeSocket();
    await room.connect(a, ws, "203.0.113.1");
    await ws.register(registration());
    await room.alarm();
    await vi.waitFor(() => expect(ws.received).toEqual([["error", { message: "The other player didn't connect in time" }]]));
    expect(room.state.storage.data.size).toBe(0);
    expect(room.state.storage.alarmAt).toBeNull();
  });

  it("survives being evicted and woken between every event", async () => {
    const room = makeRoom(async () => true);
    const a = await machine("a");
    const b = await machine("b");
    const wsA = new FakeSocket();
    const wsB = new FakeSocket();
    await room.setMachines([a.machine, b.machine]);
    room.wake();
    await room.connect(a, wsA, "203.0.113.1");
    room.wake();
    await wsA.register(registration({ hostPreference: "Likes Hosting" }));
    room.wake();
    await room.connect(b, wsB, "198.51.100.7");
    room.wake();
    await wsB.register(registration());
    await vi.waitFor(() => {
      expect(wsA.received).toEqual([["assigned", { party: "host", port: 7000 }]]);
      expect(wsB.received).toEqual([["assigned", { party: "client", hostIp: "203.0.113.1", port: 7000, route: "internet" }]]);
    });
  });

  it("plans with whatever answers it has when the local-check round times out", async () => {
    const { room, wsA, wsB } = await pair({ probe: async () => true, checkB: "never" });
    await wsA.register(registration({ hostPreference: "Likes Hosting" }));
    await wsB.register(registration());
    await new Promise((r) => setTimeout(r, 20));
    expect(wsA.events).toEqual([]);
    room.wake();
    await room.alarm();
    await vi.waitFor(() => {
      expect(wsB.received).toEqual([["assigned", { party: "client", hostIp: "203.0.113.1", port: 7000, route: "internet" }]]);
    });
  });

  it("deletes everything once it has paired the players, so a late player is turned away", async () => {
    const { room, a, wsA, wsB } = await pair({ probe: async () => true });
    await wsA.register(registration({ hostPreference: "Likes Hosting" }));
    await wsB.register(registration());
    await vi.waitFor(() => expect(wsA.closed?.reason).toBe("done"));
    expect(room.state.storage.data.size).toBe(0);
    expect(room.state.storage.alarmAt).toBeNull();

    const late = new FakeSocket();
    await room.connect(a, late, "203.0.113.1");
    await vi.waitFor(() => expect(late.received).toEqual([["error", { message: "This room isn't open" }]]));
  });

  describe("tunnel", () => {
    const iceServers = [{ urls: "stun:stun.example.com:3478" }];

    async function tunnelPair() {
      const peers = await pair({ env: { ICE_SERVERS: "stun:stun.example.com:3478" } });
      return peers;
    }

    it("assigns a tunnel and signals it as get-offer -> offer-for-answer -> send-answer", async () => {
      const { room, wsA, wsB } = await tunnelPair();
      const calls: Array<[string, unknown]> = [];
      // b is the tunnel's client (offers), a its host (answers).
      wsB.tunnel["get-offer"] = (value) => { calls.push(["b get-offer", value]); return "offer-sdp"; };
      wsA.tunnel["offer-for-answer"] = (value) => { calls.push(["a offer-for-answer", value]); return "answer-sdp"; };
      wsB.tunnel["send-answer"] = (value) => { calls.push(["b send-answer", value]); return null; };
      await wsA.register(registration({ hostPreference: "Likes Hosting" }));
      await wsB.register(registration());

      await vi.waitFor(() => expect(calls).toHaveLength(3));
      expect(wsA.received).toEqual([["assigned", { party: "host", port: 7000, webrtc: { peers: ["b"], iceServers } }]]);
      expect(wsB.received).toEqual([["assigned", {
        party: "client", hostIp: "127.0.0.1", port: 7000, route: "webrtc", webrtc: { hostId: "a", iceServers },
      }]]);
      expect(calls).toEqual([
        ["b get-offer", { peerId: "a" }],
        ["a offer-for-answer", { peerId: "b", offer: "offer-sdp" }],
        ["b send-answer", { peerId: "a", answer: "answer-sdp" }],
      ]);
      expect(wsA.closed).toBeNull();

      // Nobody reports the tunnel open in time: the match fails, and the
      // room is forgotten.
      room.wake();
      await room.alarm();
      const failed = ["error", { message: "The peer-to-peer tunnel didn't open in time" }];
      expect(wsA.received).toContainEqual(failed);
      expect(wsB.received).toContainEqual(failed);
      expect(wsA.closed?.reason).toBe("failed");
      expect(room.state.storage.data.size).toBe(0);
      expect(room.state.storage.alarmAt).toBeNull();
    });

    it("relays ICE candidates between a tunnel's two ends, across hibernation", async () => {
      const { room, wsA, wsB } = await tunnelPair();
      wsB.tunnel["get-offer"] = () => "offer-sdp";
      wsA.tunnel["offer-for-answer"] = () => "answer-sdp";
      wsB.tunnel["send-answer"] = () => null;
      await wsA.register(registration({ hostPreference: "Likes Hosting" }));
      await wsB.register(registration());
      await vi.waitFor(() => expect(wsB.events).toHaveLength(1));

      room.wake();
      wsB.bridge.sendEvent("ice-candidate", { to: "a", candidate: { candidate: "candidate:1" } });
      room.wake();
      wsA.bridge.sendEvent("ice-candidate", { to: "b", candidate: { candidate: "candidate:2" } });
      // Not to itself, and not to anyone outside the tunnel.
      wsA.bridge.sendEvent("ice-candidate", { to: "a", candidate: { candidate: "candidate:3" } });
      await vi.waitFor(() => {
        expect(wsA.received).toContainEqual(["ice-candidate", { from: "b", candidate: { candidate: "candidate:1" } }]);
        expect(wsB.received).toContainEqual(["ice-candidate", { from: "a", candidate: { candidate: "candidate:2" } }]);
      });
      expect(wsA.received.filter(([path]) => path === "ice-candidate")).toHaveLength(1);
    });

    it("doesn't relay ICE candidates before a tunnel is assigned", async () => {
      const { wsA, wsB } = await tunnelPair();
      wsB.bridge.sendEvent("ice-candidate", { to: "a", candidate: { candidate: "candidate:1" } });
      await new Promise((r) => setTimeout(r, 20));
      expect(wsA.events).toEqual([]);
    });

    it("fails the whole room when the tunnel can't be signalled", async () => {
      const { room, wsA, wsB } = await tunnelPair();
      wsB.tunnel["get-offer"] = () => { throw new Error("no WebRTC here"); };
      await wsA.register(registration({ hostPreference: "Likes Hosting" }));
      await wsB.register(registration());
      const failed = ["error", { message: expect.stringMatching(/tunnel: no WebRTC here/) }];
      await vi.waitFor(() => {
        expect(wsA.received).toContainEqual(failed);
        expect(wsB.received).toContainEqual(failed);
      });
      expect(wsA.closed?.reason).toBe("failed");
      expect(wsB.closed?.reason).toBe("failed");
      expect(room.state.storage.data.size).toBe(0);
    });

    it("times out a signalling step the peer never answers, before the room's deadline", async () => {
      const { room, wsA, wsB } = await tunnelPair();
      wsB.tunnel["get-offer"] = () => new Promise(() => {});
      await wsA.register(registration({ hostPreference: "Likes Hosting" }));
      await wsB.register(registration());
      await vi.waitFor(() => expect(room.state.storage.data.get("phase")).toBe("relaying"));

      room.wake();
      await room.alarm();
      const failed = ["error", { message: "Couldn't set up the peer-to-peer tunnel: Request timed out" }];
      expect(wsA.received).toContainEqual(failed);
      expect(wsB.received).toContainEqual(failed);
      expect(wsA.closed?.reason).toBe("failed");
      expect(room.state.storage.data.size).toBe(0);
      expect(room.state.storage.alarmAt).toBeNull();
    });

    async function signalled() {
      const peers = await tunnelPair();
      peers.wsB.tunnel["get-offer"] = () => "offer-sdp";
      peers.wsA.tunnel["offer-for-answer"] = () => "answer-sdp";
      peers.wsB.tunnel["send-answer"] = () => null;
      await peers.wsA.register(registration({ hostPreference: "Likes Hosting" }));
      await peers.wsB.register(registration());
      await vi.waitFor(() => expect(peers.room.state.storage.data.get("phase")).toBe("relaying"));
      return peers;
    }

    it("closes up and forgets the room once both ends report the tunnel open, across hibernation", async () => {
      const { room, wsA, wsB } = await signalled();
      room.wake();
      wsA.bridge.sendEvent("tunnel-open", { peerId: "b" });
      await new Promise((r) => setTimeout(r, 10));
      // Half a tunnel isn't done.
      expect(wsA.closed).toBeNull();
      room.wake();
      wsB.bridge.sendEvent("tunnel-open", { peerId: "a" });
      await vi.waitFor(() => expect(wsA.closed?.reason).toBe("done"));
      expect(wsB.closed?.reason).toBe("done");
      expect(room.state.storage.data.size).toBe(0);
      expect(room.state.storage.alarmAt).toBeNull();
    });

    it("ignores a tunnel-open naming a machine that isn't the other end", async () => {
      const { room, wsA, wsB } = await signalled();
      wsA.bridge.sendEvent("tunnel-open", { peerId: "a" });
      wsB.bridge.sendEvent("tunnel-open", { peerId: "z" });
      await new Promise((r) => setTimeout(r, 10));
      expect(wsA.closed).toBeNull();
      expect([...room.state.storage.data.keys()].filter((k) => k.startsWith("tunnel-open:"))).toEqual([]);
    });

    it("lets an end leave once it has reported, but not the other before it has", async () => {
      const { room, wsA, wsB } = await signalled();
      // b reported and left - fine.
      wsB.bridge.sendEvent("tunnel-open", { peerId: "a" });
      await new Promise((r) => setTimeout(r, 10));
      wsB.close(1000, "connected");
      await room.state.room!.webSocketClose(wsB as any, 1000, "connected");
      expect(wsA.closed).toBeNull();
      // a never did: the match fails, and the room goes.
      wsA.close(1000, "gone");
      await room.state.room!.webSocketClose(wsA as any, 1000, "gone");
      expect(room.state.storage.data.size).toBe(0);
    });

    it("fails the room when an end leaves before reporting, telling the other", async () => {
      const { room, wsA, wsB } = await signalled();
      wsB.close(1000, "gone");
      await room.state.room!.webSocketClose(wsB as any, 1000, "gone");
      expect(wsA.received).toContainEqual(["error", { message: "A player disconnected before the peer-to-peer tunnel opened" }]);
      expect(wsA.closed?.reason).toBe("failed");
      expect(room.state.storage.data.size).toBe(0);
    });
  });
});
