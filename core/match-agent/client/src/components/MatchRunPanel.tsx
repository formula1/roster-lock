import { MatchPhase, MatchRunState } from "../hooks/useMatchRun";

const PHASE_LABELS: Record<MatchPhase, string> = {
  downloading: "Downloading",
  starting: "Starting the game...",
  playing: "Match in progress - the game is running in its own window",
  ended: "Match finished",
  error: "Match failed",
};

export function matchPhaseLabel(phase: MatchPhase): string {
  return PHASE_LABELS[phase];
}

// The download/start progress for the match pages/MatchMaking is running
// (see hooks/useMatchRun). Shown in a lightbox the player can hide - the
// match keeps going either way.
export function MatchRunPanel({ run, onHide }: { run: MatchRunState, onHide: () => void }) {
  const pieceEntries = Object.entries(run.pieces);
  return (
    <div className="match-run-panel">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
        <h1>{matchPhaseLabel(run.phase)}</h1>
        <button type="button" onClick={onHide}>Hide</button>
      </div>
      {run.error && <p className="error">{run.error}</p>}
      {run.phase === "downloading" && <p>{run.roomState ?? "Connecting..."}</p>}

      {run.machines.length > 0 && (
        <>
          <h2>Players</h2>
          <ul>
            {run.machines.map((m) => (
              <li key={m.machineId}>{m.displayName} - {m.connected ? "Connected" : "Not connected"}</li>
            ))}
          </ul>
        </>
      )}

      <div className="progress-bar"><div className="progress-fill" style={{ width: `${run.overall}%` }} /></div>
      {pieceEntries.map(([key, p]) => (
        <div className="download-row" key={key}>
          <div>{p.pieceType}: {p.status}{p.error ? ` - ${p.error}` : ""}</div>
          <div className="progress-bar"><div className="progress-fill" style={{ width: `${p.progress}%` }} /></div>
        </div>
      ))}
    </div>
  );
}

// The one-line stand-in shown above the iframe while the panel is hidden.
export function MatchRunBar({ run, onShow }: { run: MatchRunState, onShow: () => void }) {
  return (
    <div className="match-run-bar">
      <span>
        {matchPhaseLabel(run.phase)}
        {run.phase === "downloading" ? ` - ${Math.round(run.overall)}%` : ""}
      </span>
      <button type="button" onClick={onShow}>Show</button>
    </div>
  );
}
