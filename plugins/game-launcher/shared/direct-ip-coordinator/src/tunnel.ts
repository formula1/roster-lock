import { createServer, connect, Server, Socket } from "node:net";
import { RTCPeerConnection, RTCDataChannel } from "werift";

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
// known to work before the game starts. Signalling (SDP and ICE candidates)
// goes through the coordinator's WebSocket - see negotiate.ts.
//
// werift is pure TypeScript, so this runs on any platform match-agent does
// (no native WebRTC build to ship per OS/arch).

export type IceServer = { urls: string | Array<string>, username?: string, credential?: string };

export type Signal =
  | { kind: "description", description: { type: "offer" | "answer", sdp: string } }
  | { kind: "candidate", candidate: unknown };

// How a tunnel talks to the one peer it's paired with.
export type SignalChannel = {
  send(signal: Signal): void,
  onSignal(handler: (signal: Signal) => void): void,
};

export type Tunnel = { close(): Promise<void> };

const CONTROL_LABEL = "control";
const TCP_LABEL_PREFIX = "tcp-";
// How long the host keeps retrying its own game's port for a new channel -
// the game may still be loading when the client's game first dials.
const GAME_CONNECT_TIMEOUT_MS = 60_000;

function wireSignalling(pc: RTCPeerConnection, signals: SignalChannel, answerOffers: boolean) {
  pc.onIceCandidate.subscribe((candidate) => {
    signals.send({ kind: "candidate", candidate: candidate ? candidate.toJSON() : null });
  });
  signals.onSignal(async (signal) => {
    try {
      if (signal.kind === "candidate") {
        if (signal.candidate) await pc.addIceCandidate(signal.candidate as never);
        return;
      }
      await pc.setRemoteDescription(signal.description);
      if (answerOffers && signal.description.type === "offer") {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        signals.send({ kind: "description", description: { type: "answer", sdp: pc.localDescription!.sdp } });
      }
    } catch {
      // A bad signal just means this attempt won't connect; the open
      // timeout reports it.
    }
  });
}

function whenOpen(channel: RTCDataChannel, pc: RTCPeerConnection, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (channel.readyState === "open") return resolve();
    const timer = setTimeout(() => reject(new Error(
      "Couldn't open a peer-to-peer tunnel to the other player (both networks may block it)"
    )), timeoutMs);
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

// The side whose game connects out (the game's "client"): listens on
// 127.0.0.1:localPort for its game, and opens a channel per connection.
export async function openTunnelClient(options: {
  localPort: number, iceServers: Array<IceServer>, signals: SignalChannel, timeoutMs?: number,
}): Promise<Tunnel> {
  const pc = new RTCPeerConnection({ iceServers: options.iceServers });
  let server: Server | null = null;
  try {
    wireSignalling(pc, options.signals, false);
    const control = pc.createDataChannel(CONTROL_LABEL);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    options.signals.send({ kind: "description", description: { type: "offer", sdp: pc.localDescription!.sdp } });
    await whenOpen(control, pc, options.timeoutMs ?? 30_000);

    let next = 0;
    server = createServer((socket) => pipe(socket, pc.createDataChannel(`${TCP_LABEL_PREFIX}${next++}`)));
    await new Promise<void>((resolve, reject) => {
      server!.once("error", reject);
      server!.listen(options.localPort, "127.0.0.1", () => resolve());
    });
  } catch (e) {
    server?.close();
    await pc.close();
    throw e;
  }
  const listening = server;
  return {
    async close() {
      await new Promise<void>((resolve) => listening.close(() => resolve()));
      await pc.close();
    },
  };
}

// The side whose game listens (the game's "host"): each channel the client
// opens becomes a TCP connection to its own game on 127.0.0.1:gamePort.
export async function openTunnelHost(options: {
  gamePort: number, iceServers: Array<IceServer>, signals: SignalChannel, timeoutMs?: number,
}): Promise<Tunnel> {
  const pc = new RTCPeerConnection({ iceServers: options.iceServers });
  try {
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
    wireSignalling(pc, options.signals, true);
    const timeoutMs = options.timeoutMs ?? 30_000;
    const channel = await Promise.race([
      control,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(
        "Couldn't open a peer-to-peer tunnel to the other player (both networks may block it)"
      )), timeoutMs)),
    ]);
    await whenOpen(channel, pc, timeoutMs);
  } catch (e) {
    await pc.close();
    throw e;
  }
  return { async close() { await pc.close(); } };
}
