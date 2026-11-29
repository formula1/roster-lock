// Decides who hosts a direct-TCP game and what address everyone else dials.
// Pure apart from the injected reachability probe, so it's unit tested
// without a Worker runtime (test/plan.test.ts).
//
// For a candidate host H, every other player P must be able to reach it.
// What P found when it checked H (LocalCheck) decides how:
//   - P read the nonce H wrote to a temp file: same computer, dial 127.0.0.1
//   - P opened a TCP connection to one of H's LAN addresses: dial that
//   - otherwise P dials H's public IP, which only works if the coordinator
//     itself could open a TCP connection to it (the probe)
// A shared public IP is deliberately not taken as "same network": networks
// nest, so two machines can share a public IP (and even a LAN address
// range) without reaching each other directly. Only an actual connection
// counts.
// Candidates are tried in order of hosting preference (those who opted out
// aren't candidates), then by machine id, so the same inputs always pick the
// same host. If no candidate works, players connect through a peer-to-peer
// WebRTC tunnel between their match-agents (PlanOptions.webrtc; null only in
// tests). Hosting preference is about opening your port to other players, so
// it plays no part in the tunnel: nobody's port is exposed there, and the hub
// is simply the lowest machine id.

import { Assignment, HostPreference, IceServer, LocalCheck, LocalCheckResults, Route } from "@roster-lock/direct-ip-coordinator-types";

export type { Assignment, IceServer, LocalCheck, Route };

export type Peer = {
  machineId: string,
  // As the coordinator saw the connection (CF-Connecting-IP) - never
  // self-reported.
  publicIp: string,
  // The port the game listens on when this machine hosts. While
  // negotiating, the match-agent holds a placeholder listener on it so
  // others (and the probe) have something to connect to.
  listenPort: number,
  // The machine's own view of its non-internal IPv4 addresses.
  localAddresses: Array<string>,
  // What this machine wrote to its rendezvous temp file.
  localNonce: string,
  // The player's own say in hosting (see HostPreference).
  hostPreference: HostPreference,
};

// checks[clientId][hostId]
export type LocalChecks = Record<string, LocalCheckResults>;

export type PlanOptions = {
  // null: tunnels are off. Otherwise the ICE servers peers use to traverse
  // NAT (STUN; TURN would be what makes a paid tier cost anything).
  webrtc: { iceServers: Array<IceServer> } | null,
};

export type Plan =
  | { ok: true, hostId: string, assignments: Record<string, Assignment> }
  | { ok: false, reason: string };

export type ReachabilityProbe = (peer: Peer) => Promise<boolean>;

export function routeBetween(host: Peer, client: Peer, checks: LocalChecks): { route: Route, hostIp: string } {
  const check = checks[client.machineId]?.[host.machineId];
  if (check?.fileNonce && check.fileNonce === host.localNonce) return { route: "same-computer", hostIp: "127.0.0.1" };
  if (check?.reachableAddress && host.localAddresses.includes(check.reachableAddress)) {
    return { route: "same-network", hostIp: check.reachableAddress };
  }
  return { route: "internet", hostIp: host.publicIp };
}

const PREFERENCE_RANK: Record<HostPreference, number> = { "Likes Hosting": 0, "Willing to Host": 1, "Do not Host": 2 };

const byMachineId = (a: Peer, b: Peer) => a.machineId < b.machineId ? -1 : a.machineId > b.machineId ? 1 : 0;

// Who may host a direct connection, in the order they're tried: those who
// like hosting, then those willing to, each by machine id (so the same inputs
// always pick the same host). A player who opted out isn't one, however
// reachable their port.
export function candidateOrder(peers: Array<Peer>): Array<Peer> {
  return peers
    .filter((peer) => peer.hostPreference !== "Do not Host")
    .sort((a, b) => PREFERENCE_RANK[a.hostPreference] - PREFERENCE_RANK[b.hostPreference] || byMachineId(a, b));
}

export async function planConnection(
  peers: Array<Peer>, checks: LocalChecks, canReach: ReachabilityProbe, options: PlanOptions = { webrtc: null },
): Promise<Plan> {
  if (peers.length < 2) return { ok: false, reason: "A direct game needs at least two players" };

  const probed = new Map<string, Promise<boolean>>();
  const reachable = (peer: Peer) => {
    let result = probed.get(peer.machineId);
    if (!result) {
      result = canReach(peer).catch(() => false);
      probed.set(peer.machineId, result);
    }
    return result;
  };

  for (const host of candidateOrder(peers)) {
    const others = peers.filter((peer) => peer.machineId !== host.machineId);
    const routes = others.map((client) => ({ client, ...routeBetween(host, client, checks) }));
    if (routes.some(({ route }) => route === "internet") && !(await reachable(host))) continue;

    const assignments: Record<string, Assignment> = {
      [host.machineId]: { party: "host", port: host.listenPort },
    };
    for (const { client, route, hostIp } of routes) {
      assignments[client.machineId] = { party: "client", hostIp, port: host.listenPort, route };
    }
    return { ok: true, hostId: host.machineId, assignments };
  }

  // Nobody hosts directly: a tunnel. No port is opened to anyone, so hosting
  // preference doesn't apply - the hub is the lowest machine id.
  if (options.webrtc) {
    const { iceServers } = options.webrtc;
    const [host] = [...peers].sort(byMachineId);
    const clients = peers.filter((peer) => peer.machineId !== host.machineId);
    const assignments: Record<string, Assignment> = {
      [host.machineId]: { party: "host", port: host.listenPort, webrtc: { peers: clients.map((c) => c.machineId), iceServers } },
    };
    for (const client of clients) {
      assignments[client.machineId] = {
        party: "client", hostIp: "127.0.0.1", port: client.listenPort, route: "webrtc",
        webrtc: { hostId: host.machineId, iceServers },
      };
    }
    return { ok: true, hostId: host.machineId, assignments };
  }

  const ports = [...new Set(peers.map((peer) => peer.listenPort))].join("/");
  if (candidateOrder(peers).length === 0) {
    return { ok: false, reason: "Nobody in this match allows hosting a direct connection - one player needs to allow hosting" };
  }
  return {
    ok: false,
    reason: "Neither player can accept a connection from the internet, and you aren't on a network that "
      + `connects you directly. One of you needs to forward TCP port ${ports} to this computer.`,
  };
}
