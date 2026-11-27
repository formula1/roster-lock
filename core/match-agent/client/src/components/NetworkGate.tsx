import { ReactNode, useEffect, useState } from "react";
import { canPlayOnline, useNetwork } from "../context/NetworkContext";

// Runs the network check (see NetworkContext) and only renders its children
// - the matchmaker - once this machine is known to be connectable: it can
// host, or it can use a WebRTC tunnel. Otherwise explains what to change.
export function NetworkGate({ children }: { children: ReactNode }) {
  const { check, checkUrl, setCheckUrl, runCheck, skipCheck } = useNetwork();
  const [editingUrl, setEditingUrl] = useState(false);

  useEffect(() => {
    if (check.status === "idle") runCheck();
  }, [check.status, runCheck]);

  if (check.status === "skipped") return <>{children}</>;
  if (check.status === "done" && canPlayOnline(check.report)) {
    return (
      <>
        <NetworkSummary />
        {children}
      </>
    );
  }

  return (
    <div className="network-gate">
      <h2>Checking your connection</h2>
      {(check.status === "idle" || check.status === "checking") && (
        <p>Testing whether other players can reach this computer...</p>
      )}
      {check.status === "failed" && <p className="error">{check.error}</p>}
      {check.status === "done" && (
        <>
          <p className="error">
            Other players can't connect to this computer, and peer-to-peer connections are blocked on this
            network - so there's no way to set up a match.
          </p>
          <PortForwardingHelp />
          <p>Or, if UDP is blocked on purpose (some school or work networks do), try another network.</p>
        </>
      )}
      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
        <button type="button" onClick={() => runCheck()} disabled={check.status === "checking"}>Check again</button>
        <button type="button" onClick={() => setEditingUrl(!editingUrl)}>Check service</button>
        {/* Only when the check itself couldn't run - never after it found
            this machine unconnectable. */}
        {check.status === "failed" && (
          <button type="button" onClick={skipCheck}>Continue without checking</button>
        )}
      </div>
      {editingUrl && (
        <input
          aria-label="Network check service URL"
          style={{ width: "100%" }}
          value={checkUrl}
          onChange={(e) => setCheckUrl(e.target.value)}
        />
      )}
    </div>
  );
}

function PortForwardingHelp() {
  const { hostPort } = useNetwork();
  return (
    <div>
      <p>To let other players connect, forward TCP port {hostPort} to this computer (your hosting port - change it in a game launcher's settings):</p>
      <ol>
        <li>Find this computer's local IP address (your system's network settings).</li>
        <li>Open your router's admin page (often 192.168.0.1 or 192.168.1.1).</li>
        <li>Add a port forwarding rule: TCP, port {hostPort}, to that local IP.</li>
        <li>Allow the match agent through this computer's firewall, then check again.</li>
      </ol>
    </div>
  );
}

// One line above the matchmaker, so a player knows what their network can do.
// No re-check here: re-running would unmount the matchmaker iframe (and any
// match in it) while the check runs.
function NetworkSummary() {
  const { check } = useNetwork();
  const [showHelp, setShowHelp] = useState(false);
  if (check.status !== "done") return null;
  const { canHost, canUseWebRTC, symmetricNat } = check.report;
  const text = canHost && canUseWebRTC
    ? "Your connection can host matches and use peer-to-peer."
    : canHost
      ? "Your connection can host matches (peer-to-peer is blocked, so you'll host)."
      : symmetricNat
        ? "Your connection uses peer-to-peer only, and your router's NAT can block it against some players."
        : "Your connection uses peer-to-peer only - forwarding a port would let you host.";
  return (
    <div className="network-summary">
      <span>{text}</span>
      {!canHost && <button type="button" onClick={() => setShowHelp(!showHelp)}>How to host</button>}
      {showHelp && <PortForwardingHelp />}
    </div>
  );
}
