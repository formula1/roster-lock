import { RTCPeerConnection } from "werift";
import { holdPort, releasePort } from "./negotiate";
import type { IceServer } from "./tunnel";

// What a player's network allows, checked when they join a room - before a
// match depends on it. Three questions:
//   - can other players reach this machine's game port over the internet?
//     (the coordinator tries a TCP connection back to it) -> it can host
//   - does UDP to a STUN server work at all? -> WebRTC is possible
//   - does the router give a different public port per destination
//     (symmetric NAT)? -> peer-to-peer tunnels often fail against it
// A player who can't host and fails either UDP question is the likely cause
// when a match can't connect.

export type NetworkReport = {
  publicIp: string | null,
  // null when the check couldn't be made (coordinator unreachable).
  tcpReachable: boolean | null,
  // Something else on this machine already had the port, so it couldn't be
  // held for the check - tcpReachable then says nothing about the game.
  portBusy: boolean,
  udpReachable: boolean,
  // null with fewer than two STUN answers - can't tell.
  symmetricNat: boolean | null,
  // The coordinator's signed TCP result, passed along untouched, so a
  // matchmaker can trust tcpReachable without trusting this machine. null
  // when the coordinator doesn't sign (or couldn't be reached).
  tcpProof: TcpProof | null,
};

export type TcpProof = { payload: Record<string, unknown>, signature: string };

type CoordinatorCheck = {
  publicIp: string, tcpReachable: boolean, iceServers: Array<IceServer>, proof?: TcpProof | null,
};

function checkUrl(coordinatorUrl: string, port: number): string {
  const url = new URL("network-check", coordinatorUrl.endsWith("/") ? coordinatorUrl : `${coordinatorUrl}/`);
  url.searchParams.set("port", String(port));
  return url.toString();
}

// "candidate:<foundation> <component> <transport> <priority> <ip> <port> typ <type> ..."
export function parseCandidate(candidate: string): { ip: string, port: number, type: string } | null {
  const parts = candidate.replace(/^candidate:/, "").split(/\s+/);
  const typIndex = parts.indexOf("typ");
  if (parts.length < 6 || typIndex === -1) return null;
  const port = Number(parts[5]);
  if (!Number.isInteger(port)) return null;
  return { ip: parts[4], port, type: parts[typIndex + 1] };
}

// The public addresses STUN servers saw this machine as. Different ports for
// the same public IP means the router maps each destination separately.
async function gatherReflexive(iceServers: Array<IceServer>, timeoutMs: number): Promise<Array<{ ip: string, port: number }>> {
  const pc = new RTCPeerConnection({ iceServers });
  const found: Array<{ ip: string, port: number }> = [];
  try {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      pc.onIceCandidate.subscribe((candidate) => {
        if (!candidate) { clearTimeout(timer); resolve(); return; }
        const parsed = parseCandidate(candidate.candidate);
        if (parsed?.type === "srflx") found.push({ ip: parsed.ip, port: parsed.port });
      });
      pc.createDataChannel("network-check");
      pc.createOffer().then((offer) => pc.setLocalDescription(offer)).catch(() => resolve());
    });
  } finally {
    await pc.close();
  }
  return found;
}

export function judgeNat(reflexive: Array<{ ip: string, port: number }>): { udpReachable: boolean, symmetricNat: boolean | null } {
  if (reflexive.length === 0) return { udpReachable: false, symmetricNat: null };
  const distinct = new Set(reflexive.map(({ ip, port }) => `${ip}:${port}`));
  if (reflexive.length < 2) return { udpReachable: true, symmetricNat: null };
  return { udpReachable: true, symmetricNat: distinct.size > 1 };
}

export async function checkNetwork(options: {
  coordinatorUrl: string, port: number, fallbackIceServers?: Array<IceServer>, timeoutMs?: number,
}): Promise<NetworkReport> {
  const timeoutMs = options.timeoutMs ?? 5000;
  const held = await holdPort(options.port);
  let coordinator: CoordinatorCheck | null = null;
  try {
    const response = await fetch(checkUrl(options.coordinatorUrl, options.port), { signal: AbortSignal.timeout(timeoutMs * 2) });
    if (response.ok) coordinator = await response.json() as CoordinatorCheck;
  } catch {
    // Reported as an unknown tcpReachable below.
  } finally {
    await releasePort(held);
  }

  const iceServers = coordinator?.iceServers ?? options.fallbackIceServers ?? [];
  const reflexive = iceServers.length > 0 ? await gatherReflexive(iceServers, timeoutMs) : [];
  return {
    publicIp: coordinator?.publicIp ?? reflexive[0]?.ip ?? null,
    tcpReachable: coordinator && held ? coordinator.tcpReachable : null,
    portBusy: held === null,
    tcpProof: coordinator && held ? coordinator.proof ?? null : null,
    ...judgeNat(reflexive),
  };
}
