import { useEffect, useState } from "react";
import { useMatchAgent } from "../context/MatchAgentContext";
import { subscribeToGameProcesses, stopGameLauncher, GameProcessSummary } from "../api/matchAgent";

// Every game process this machine's match-agent has started, regardless of
// which page launched it - lets a player see a game is actually running,
// and close it,
// without having to go find the real game window. Status is pushed over WS
// (see gameProcessesWs) rather than polled, including the update once a
// closed/exited process's status actually flips. Rendered both as the /game
// page and as a lightbox over pages/MatchMaking, so checking on a game
// doesn't unload the matchmaker iframe.
export function GameProcessList({ onHide }: { onHide?: () => void }) {
  const { settings } = useMatchAgent();
  const [processes, setProcesses] = useState<Array<GameProcessSummary>>([]);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    const unsubscribe = subscribeToGameProcesses(
      settings.url, settings.authCode,
      (next) => setProcesses(next),
      (e) => setError(e.message)
    );
    return unsubscribe;
  }, [settings]);

  const handleClose = async (proc: GameProcessSummary) => {
    setStoppingId(proc.handleId);
    setError(null);
    try {
      await stopGameLauncher(settings.url, settings.authCode, proc.pluginName, proc.handleId);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStoppingId(null);
    }
  };

  return (
    <div className="game-process-panel">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
        <h1>Games</h1>
        {onHide && <button type="button" onClick={onHide}>Hide</button>}
      </div>
      {error && <p className="error">{error}</p>}
      <ul className="game-process-list">
        {processes.map((proc) => (
          <li key={proc.handleId} className="game-process-row">
            <span>{proc.pluginName}</span>
            <span>{proc.exited === false ? "Running" : `Exited (code ${proc.exited.code})`}</span>
            <button
              type="button"
              disabled={proc.exited !== false || stoppingId === proc.handleId}
              onClick={() => handleClose(proc)}
            >
              {stoppingId === proc.handleId ? "Closing..." : "Close"}
            </button>
          </li>
        ))}
      </ul>
      {processes.length === 0 && !error && <p>No games have been started through this match-agent yet.</p>}
    </div>
  );
}
