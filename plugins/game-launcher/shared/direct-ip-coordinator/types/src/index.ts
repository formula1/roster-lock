// The WebSocket protocol between a match-agent (../client) and the direct-IP
// coordinator (../server): @roster-lock/utils' MessageBridge (requests,
// responses and events) as JSON text frames. Both sides import it from here;
// ../tests runs them against each other.
//
// Connect to /rooms/:roomId/ws?machineId=&t=&sig= (coordinatorSocketUrl),
// where roomId is the relay room id. A room relay-server never announced (or
// that already finished) refuses the upgrade with a 404. Otherwise anything
// but one of the machines relay-server's webhook listed, signing with that
// machine's key, is sent an "error" event and closed. Everything after that
// comes from that machine, so nothing further is signed.
//
//   peer -> coordinator   request "register" RegisterRequest -> null
//   coordinator -> peer   request "local-check" LocalCheckRequest -> LocalCheckResults
//                           (once every machine has registered)
//   coordinator -> peer   event "assigned" Assignment, or event "error" ErrorEvent
//                           - then it closes, unless the assignment carries a
//                           tunnel
//
// A tunnel (WebRTC) is signalled through the coordinator, which drives it as
// three requests per tunnel - the tunnel's client offers, its host answers:
//   coordinator -> client  request "get-offer" { peerId: host } -> offer SDP
//   coordinator -> host    request "offer-for-answer" { peerId: client, offer } -> answer SDP
//   coordinator -> client  request "send-answer" { peerId: host, answer } -> null
// while both ends trickle ICE candidates through it:
//   peer -> coordinator   event "ice-candidate" { to, candidate }
//   coordinator -> peer   event "ice-candidate" { from, candidate }
// and each end reports its tunnel open:
//   peer -> coordinator   event "tunnel-open" { peerId }
// The host has one tunnel per client. Once every tunnel has been reported
// open by both its ends, the room closes everyone's socket and deletes
// itself. Any tunnel failing - or not opening in time - fails the whole
// room: every player gets an "error" event.
//
// The local check is how two machines prove they're on one computer (one
// read the nonce the other wrote to a temp file) or one network (one opened
// a TCP connection to the other's LAN address) - nothing self-reported, and
// a shared public IP alone proves neither.

// The CoordinatorType (@roster-lock/types) a game launcher lists this
// coordinator under, and a matchmaker names in a match's ConnectionSetup.
export const DIRECT_IP_COORDINATOR = "direct-ip";

// ---- connecting ----

export const CONNECT_SIGNATURE_SERVICE = "direct-ip-rendezvous-connect";

// The connection's query string: machineId, t (the timestamp, ms) and sig -
// SIGNATURE.ASYMMETRIC.createSignature(<the machine's per-match private
// key>, signedConnection(...)).
export type ConnectAuth = { machineId: string, timestamp: number, signature: string };

export const CONNECT_QUERY = { machineId: "machineId", timestamp: "t", signature: "sig" } as const;

export function signedConnection(auth: { roomId: string, machineId: string, timestamp: number }) {
  return {
    service: CONNECT_SIGNATURE_SERVICE,
    roomId: auth.roomId,
    machineId: auth.machineId,
    timestamp: auth.timestamp,
  };
}

// The room's WebSocket URL on a coordinator (http(s) becomes ws(s)).
export function coordinatorSocketUrl(coordinatorUrl: string, roomId: string, auth?: ConnectAuth): string {
  const url = new URL(`rooms/${encodeURIComponent(roomId)}/ws`, coordinatorUrl.endsWith("/") ? coordinatorUrl : `${coordinatorUrl}/`);
  url.protocol = url.protocol === "https:" ? "wss:" : url.protocol === "http:" ? "ws:" : url.protocol;
  if (auth) {
    url.searchParams.set(CONNECT_QUERY.machineId, auth.machineId);
    url.searchParams.set(CONNECT_QUERY.timestamp, String(auth.timestamp));
    url.searchParams.set(CONNECT_QUERY.signature, auth.signature);
  }
  return url.toString();
}

// The other way round: null when anything is missing.
export function readConnectAuth(params: URLSearchParams): ConnectAuth | null {
  const machineId = params.get(CONNECT_QUERY.machineId);
  const timestamp = Number(params.get(CONNECT_QUERY.timestamp));
  const signature = params.get(CONNECT_QUERY.signature);
  if (!machineId || !signature || !Number.isFinite(timestamp)) return null;
  return { machineId, timestamp, signature };
}

// ---- message paths ----

export const DIRECT_IP_PATH = {
  register: "register",
  localCheck: "local-check",
  assigned: "assigned",
  error: "error",
  getOffer: "get-offer",
  offerForAnswer: "offer-for-answer",
  sendAnswer: "send-answer",
  iceCandidate: "ice-candidate",
  tunnelOpen: "tunnel-open",
} as const;

// ---- message values ----

// A player's own say in hosting a direct connection (a per-machine setting,
// not the matchmaker's) - whether others may connect straight to this
// machine's port. Players who like hosting are tried first, then those
// willing to; one who opts out is never a direct host, even when their port
// is reachable. The coordinator still only picks a host the others can
// reach. A WebRTC tunnel is the fallback when nobody can host directly, and
// anyone may end up at the hub of that - opting out included.
export const HOST_PREFERENCES = ["Likes Hosting", "Willing to Host", "Do not Host"] as const;
export type HostPreference = typeof HOST_PREFERENCES[number];

export type RegisterRequest = {
  listenPort: number,
  localAddresses: Array<string>,
  // Random; written to this machine's rendezvous temp file.
  localNonce: string,
  hostPreference: HostPreference,
};

// Asks a peer to check every other machine: read its temp file, and try a
// TCP connection to its LAN addresses on its (held) listen port.
export type LocalCheckRequest = {
  peers: Array<{ machineId: string, localAddresses: Array<string>, listenPort: number }>,
};

// What one machine found when checking another.
export type LocalCheck = {
  // The other machine's temp file contents, if this machine could read it.
  fileNonce: string | null,
  // The first of the other machine's LAN addresses this one could connect to.
  reachableAddress: string | null,
};

// By the checked machine's id.
export type LocalCheckResults = Record<string, LocalCheck>;

export type Route = "same-computer" | "same-network" | "internet" | "webrtc";

export type IceServer = { urls: string | Array<string>, username?: string, credential?: string };

// With a tunnel, the host's match-agent connects each client's tunnel to its
// own game, and each client's game dials its own match-agent on 127.0.0.1 at
// its own port.
export type Assignment =
  | { party: "host", port: number, webrtc?: { peers: Array<string>, iceServers: Array<IceServer> } }
  | { party: "client", hostIp: string, port: number, route: Route, webrtc?: { hostId: string, iceServers: Array<IceServer> } };

export type AssignedEvent = Assignment;

export type ErrorEvent = { message: string };

export type GetOfferRequest = { peerId: string };
export type OfferForAnswerRequest = { peerId: string, offer: string };
export type SendAnswerRequest = { peerId: string, answer: string };

export type OutgoingIceCandidate = { to: string, candidate: unknown };
export type RelayedIceCandidate = { from: string, candidate: unknown };
// This end's tunnel to peerId is open.
export type TunnelOpenEvent = { peerId: string };

// Each path's value, by direction - [request, response] for requests.
export type PeerRequests = {
  [DIRECT_IP_PATH.register]: [RegisterRequest, null],
};
export type PeerEvents = {
  [DIRECT_IP_PATH.iceCandidate]: OutgoingIceCandidate,
  [DIRECT_IP_PATH.tunnelOpen]: TunnelOpenEvent,
};
export type CoordinatorRequests = {
  [DIRECT_IP_PATH.localCheck]: [LocalCheckRequest, LocalCheckResults],
  [DIRECT_IP_PATH.getOffer]: [GetOfferRequest, string],
  [DIRECT_IP_PATH.offerForAnswer]: [OfferForAnswerRequest, string],
  [DIRECT_IP_PATH.sendAnswer]: [SendAnswerRequest, null],
};
export type CoordinatorEvents = {
  [DIRECT_IP_PATH.assigned]: AssignedEvent,
  [DIRECT_IP_PATH.error]: ErrorEvent,
  [DIRECT_IP_PATH.iceCandidate]: RelayedIceCandidate,
};

// ---- the join-time network check (GET /network-check?port=) ----

// What a signed /network-check result vouches for (its payload's service).
export const TCP_PROOF_SERVICE = "tcp-reachability";

export type TcpProofPayload = {
  service: typeof TCP_PROOF_SERVICE,
  publicIp: string,
  port: number,
  tcpReachable: boolean,
  checkedAt: number,
};
