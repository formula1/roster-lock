import { createContext, ReactNode, useCallback, useContext, useState } from "react";
import { NetworkReport } from "@roster-lock/types";
import { useMatchAgent } from "./MatchAgentContext";
import { checkNetwork } from "../api/matchAgent";
import { DEFAULT_HOST_PORT, DEFAULT_NETWORK_CHECK_URL } from "../constants";
import { directIpHostPort } from "../utils/hostPort";

const URL_STORAGE_KEY = "match-agent-client:network-check-url";

// What this machine's network allows for direct-TCP games, checked once per
// session before any matchmaker opens (pages/MatchMaking):
//   canHost       - other players can reach this machine's game port
//   canUseWebRTC  - a peer-to-peer tunnel should get through
// A player with neither can't be connected to anyone, so matchmaking is
// closed to them until they fix it. One with only canHost ends up hosting:
// the coordinator always prefers a player it can reach.
// "skipped": no check service configured (an empty URL), or the player chose
// to continue after the check itself couldn't run. Never after a check that
// ran and found the machine unconnectable.
export type NetworkCheckState =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "done", report: NetworkReport }
  | { status: "failed", error: string }
  | { status: "skipped" };

type NetworkContextValue = {
  check: NetworkCheckState,
  // The hosting port the check probes (utils/hostPort.ts) - the one to
  // forward.
  hostPort: number,
  checkUrl: string,
  setCheckUrl: (url: string) => void,
  runCheck: () => Promise<void>,
  // Only offered when the check couldn't run (status "failed").
  skipCheck: () => void,
};

const NetworkContext = createContext<NetworkContextValue | null>(null);

// Unset means the default; an explicit "" turns the check off (for setups
// with no direct-ip coordinator, e.g. the titled-room example).
function loadUrl(): string {
  try {
    return localStorage.getItem(URL_STORAGE_KEY) ?? DEFAULT_NETWORK_CHECK_URL;
  } catch {
    return DEFAULT_NETWORK_CHECK_URL;
  }
}

export function NetworkProvider({ children }: { children: ReactNode }) {
  const { settings } = useMatchAgent();
  const [check, setCheck] = useState<NetworkCheckState>({ status: "idle" });
  const [checkUrl, setCheckUrlState] = useState(loadUrl);
  const [hostPort, setHostPort] = useState(DEFAULT_HOST_PORT);

  const setCheckUrl = useCallback((url: string) => {
    setCheckUrlState(url);
    try { localStorage.setItem(URL_STORAGE_KEY, url); } catch { /* storage unavailable */ }
  }, []);

  const skipCheck = useCallback(() => setCheck({ status: "skipped" }), []);

  const runCheck = useCallback(async () => {
    if (!checkUrl.trim()) {
      setCheck({ status: "skipped" });
      return;
    }
    setCheck({ status: "checking" });
    try {
      const port = await directIpHostPort(settings.url, settings.authCode);
      setHostPort(port);
      const raw = await checkNetwork(settings.url, settings.authCode, checkUrl, port);
      if (raw.tcpReachable === null && !raw.udpReachable) {
        throw new Error(
          raw.portBusy
            ? `Something else on this computer is using port ${port} - close it and check again.`
            : `Couldn't reach the network check service at ${checkUrl}.`
        );
      }
      setCheck({
        status: "done",
        report: {
          publicIp: raw.publicIp,
          canHost: raw.tcpReachable === true,
          // Symmetric NAT is only a warning: it fails against another
          // symmetric NAT, but usually gets through to everyone else.
          canUseWebRTC: raw.udpReachable,
          udpReachable: raw.udpReachable,
          symmetricNat: raw.symmetricNat,
          checkedAt: Date.now(),
          tcpProof: raw.tcpProof,
        },
      });
    } catch (e) {
      setCheck({ status: "failed", error: (e as Error).message });
    }
  }, [settings.url, settings.authCode, checkUrl]);

  return (
    <NetworkContext.Provider value={{ check, hostPort, checkUrl, setCheckUrl, runCheck, skipCheck }}>
      {children}
    </NetworkContext.Provider>
  );
}

export function useNetwork(): NetworkContextValue {
  const ctx = useContext(NetworkContext);
  if (!ctx) throw new Error("useNetwork must be used within a NetworkProvider");
  return ctx;
}

export function canPlayOnline(report: NetworkReport): boolean {
  return report.canHost || report.canUseWebRTC;
}
