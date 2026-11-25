import { createServer, connect, Server, Socket } from "node:net";
import { RTCPeerConnection, RTCDataChannel } from "werift";
import type { IceServer } from "@roster-lock/direct-ip-coordinator-types";

// The "webrtc" route: for a direct-TCP game when neither player can accept a
// connection, each match-agent bridges its game's TCP to a WebRTC data
// channel, so the traffic goes player to player (NAT traversal via STUN).
// There is deliberately no server relay (TCP -> WebSocket -> server ->
// WebSocket -> TCP): a game connects directly, or over WebRTC, or not at all.
//
//   client game --TCP--> client match-agent (listens on 127.0.0.1:port)
//     --WebRTC data channel--> host match-agent --TCP--> host game
//
// One data channel per TCP connection the client's game opens, labelled
// "tcp-<n>"; a "control" channel is opened up front so the connection is
// known to work before the game starts.
//
// Signalling goes through the coordinator (see negotiate.ts), which drives
// it as three requests - the client makes the offer, the host answers it,
// the client takes the answer:
//   const offer = await client.createOffer()
//   const answer = await host.answer(offer)
//   await client.acceptAnswer(answer)
// - while each side trickles its ICE candidates to the other
// (onCandidate -> addRemoteCandidate). Candidates that arrive before this
// side has the other's description are held until it does.
//
// werift is pure TypeScript, so this runs on any platform match-agent does
// (no native WebRTC build to ship per OS/arch).

export type { IceServer };

export type Tunnel = { close(): Promise<void> };

type TunnelEnd = {
  // A candidate the other side found.
  addRemoteCandidate(candidate: unknown): Promise<void>,
  // Resolves once the tunnel's control channel is open; rejects if it
  // doesn't open within timeoutMs of this end being created.
  opened: Promise<Tunnel>,
  close(): Promise<void>,
};

export type TunnelClient = TunnelEnd & {
  createOffer(): Promise<string>,
  acceptAnswer(sdp: string): Promise<void>,
};

export type TunnelHost = TunnelEnd & {
  answer(offerSdp: string): Promise<string>,
};

type TunnelOptions = {
  iceServers: Array<IceServer>,
  // A candidate this side found - for the other side's addRemoteCandidate.
  onCandidate: (candidate: unknown) => void,
  timeoutMs?: number,
};

const CONTROL_LABEL = "control";
const TCP_LABEL_PREFIX = "tcp-";
const DEFAULT_OPEN_TIMEOUT_MS = 30_000;
const OPEN_FAILED = "Couldn't open a peer-to-peer tunnel to the other player (both networks may block it)";
// How long the host keeps retrying its own game's port for a new channel -
// the game may still be loading when the client's game first dials.
const GAME_CONNECT_TIMEOUT_MS = 60_000;

// The peer connection plus held remote candidates.
function peerConnection(options: TunnelOptions) {
  const pc = new RTCPeerConnection({ iceServers: options.iceServers });
  pc.onIceCandidate.subscribe((candidate) => {
    if (candidate) options.onCandidate(candidate.toJSON());
  });
  let held: Array<unknown> | null = [];
  const addCandidate = async (candidate: unknown) => {
    // A bad candidate just means that path won't connect; the open
    // timeout reports it if none do.
    try { await pc.addIceCandidate(candidate as never); } catch { /* ignored */ }
  };
  return {
    pc,
    async addRemoteCandidate(candidate: unknown) {
      if (!candidate) return;
      if (held) held.push(candidate);
      else await addCandidate(candidate);
    },
    async setRemoteDescription(description: { type: "offer" | "answer", sdp: string }) {
      await pc.setRemoteDescription(description);
      const waiting = held ?? [];
      held = null;
      for (const candidate of waiting) await addCandidate(candidate);
    },
  };
}

// Never an unhandled rejection: callers may only look at `opened` later.
function settled<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => {});
  return promise;
}

function whenOpen(channel: RTCDataChannel, pc: RTCPeerConnection, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (channel.readyState === "open") return resolve();
    const timer = setTimeout(() => reject(new Error(OPEN_FAILED)), timeoutMs);
    channel.stateChanged.subscribe((state) => {
      if (state === "open") { clearTimeout(timer); resolve(); }
    });
    pc.connectionStateChange.subscribe((state) => {
      if (state === "failed") {
        clearTimeout(timer);
        reject(new Error("The peer-to-peer tunnel to the other player failed to connect"));
      }
    });
  });
}

// Shuttles bytes between a TCP socket and a data channel until either side
// closes. Data from the socket that arrives before the channel opens is held.
function pipe(socket: Socket, channel: RTCDataChannel) {
  const pending: Array<Buffer> = [];
  const flush = () => { for (const chunk of pending.splice(0)) channel.send(chunk); };
  socket.on("data", (data) => {
    const chunk = typeof data === "string" ? Buffer.from(data) : data;
    if (channel.readyState === "open") channel.send(chunk);
    else pending.push(chunk);
  });
  channel.stateChanged.subscribe((state) => {
    if (state === "open") flush();
    if (state === "closed") socket.destroy();
  });
  channel.onMessage.subscribe((data) => {
    if (!socket.destroyed) socket.write(typeof data === "string" ? Buffer.from(data) : data);
  });
  socket.on("close", () => { if (channel.readyState !== "closed") channel.close(); });
  socket.on("error", () => socket.destroy());
  if (channel.readyState === "open") flush();
}

function connectWithRetry(port: number, timeoutMs: number): Promise<Socket> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = connect({ host: "127.0.0.1", port });
      socket.once("connect", () => resolve(socket));
      socket.once("error", () => {
        socket.destroy();
        if (Date.now() >= deadline) reject(new Error(`The game never started listening on port ${port}`));
        else setTimeout(attempt, 250);
      });
    };
    attempt();
  });
}

// The side whose game connects out (the game's "client"): once open,
// listens on 127.0.0.1:localPort for its game and opens a channel per
// connection.
export function createTunnelClient(options: TunnelOptions & { localPort: number }): TunnelClient {
  const connection = peerConnection(options);
  const { pc } = connection;
  const control = pc.createDataChannel(CONTROL_LABEL);
  let server: Server | null = null;
  const close = async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await pc.close();
  };
  const opened = settled((async () => {
    try {
      await whenOpen(control, pc, options.timeoutMs ?? DEFAULT_OPEN_TIMEOUT_MS);
      let next = 0;
      server = createServer((socket) => pipe(socket, pc.createDataChannel(`${TCP_LABEL_PREFIX}${next++}`)));
      await new Promise<void>((resolve, reject) => {
        server!.once("error", reject);
        server!.listen(options.localPort, "127.0.0.1", () => resolve());
      });
    } catch (e) {
      await close();
      throw e;
    }
    return { close };
  })());
  return {
    opened,
    close,
    addRemoteCandidate: connection.addRemoteCandidate,
    async createOffer() {
      await pc.setLocalDescription(await pc.createOffer());
      return pc.localDescription!.sdp;
    },
    async acceptAnswer(sdp) {
      await connection.setRemoteDescription({ type: "answer", sdp });
    },
  };
}

// The side whose game listens (the game's "host"): each channel the client
// opens becomes a TCP connection to its own game on 127.0.0.1:gamePort.
export function createTunnelHost(options: TunnelOptions & { gamePort: number }): TunnelHost {
  const connection = peerConnection(options);
  const { pc } = connection;
  const close = async () => { await pc.close(); };
  const control = new Promise<RTCDataChannel>((resolve) => {
    pc.onDataChannel.subscribe((channel) => {
      if (channel.label === CONTROL_LABEL) return resolve(channel);
      if (!channel.label.startsWith(TCP_LABEL_PREFIX)) return;
      const held: Array<Buffer> = [];
      const hold = channel.onMessage.subscribe((data) => {
        held.push(typeof data === "string" ? Buffer.from(data) : data);
      });
      connectWithRetry(options.gamePort, GAME_CONNECT_TIMEOUT_MS).then((socket) => {
        hold.unSubscribe();
        for (const chunk of held) socket.write(chunk);
        pipe(socket, channel);
      }).catch(() => channel.close());
    });
  });
  const timeoutMs = options.timeoutMs ?? DEFAULT_OPEN_TIMEOUT_MS;
  const opened = settled((async () => {
    try {
      const channel = await Promise.race([
        control,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error(OPEN_FAILED)), timeoutMs)),
      ]);
      await whenOpen(channel, pc, timeoutMs);
    } catch (e) {
      await close();
      throw e;
    }
    return { close };
  })());
  return {
    opened,
    close,
    addRemoteCandidate: connection.addRemoteCandidate,
    async answer(offerSdp) {
      await connection.setRemoteDescription({ type: "offer", sdp: offerSdp });
      await pc.setLocalDescription(await pc.createAnswer());
      return pc.localDescription!.sdp;
    },
  };
}
