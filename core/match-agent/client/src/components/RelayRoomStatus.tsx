import { MachineDownload, MatchRunState } from "../hooks/useMatchRun";

const RING_RADIUS = 8;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function clampPercent(value: number){
  if(!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

// ✓ done, ✗ failed, otherwise a ring filling up with the machine's overall
// progress (empty while it hasn't reported anything yet).
function DownloadStatusIcon({ download }: { download: MachineDownload }){
  if(download.status === "complete"){
    return <span className="download-status-icon success" role="img" aria-label="Downloaded">✓</span>;
  }
  if(download.status === "failed"){
    return <span className="download-status-icon error" role="img" aria-label="Download failed">✗</span>;
  }
  const percent = clampPercent(download.overall);
  const label = download.status === "waiting" ? "Waiting to download" : `Downloading, ${Math.round(percent)}%`;
  return (
    <svg className="download-status-icon download-ring" viewBox="0 0 20 20" role="img" aria-label={label}>
      <circle className="download-ring-track" cx="10" cy="10" r={RING_RADIUS} />
      <circle
        className="download-ring-fill"
        cx="10" cy="10" r={RING_RADIUS}
        strokeDasharray={RING_CIRCUMFERENCE}
        strokeDashoffset={RING_CIRCUMFERENCE * (1 - percent / 100)}
      />
    </svg>
  );
}

// Each machine in the relay room and where its downloads are at, plus this
// machine's own per-piece breakdown. Fed by the relay's download-progress
// events, each tagged with the machine it's about (see hooks/useMatchRun).
export function RelayRoomStatus({ run }: { run: MatchRunState }){
  const own = run.downloads[run.ownPublicKey];
  const ownPieces = Object.entries(own?.pieces ?? {});

  return (
    <div className="relay-room-status">
      <h2>Players</h2>
      {run.machines.length === 0 ? <p>Connecting...</p> : (
        <ul className="relay-room-machines">
          {run.machines.map((m) => {
            const download = run.downloads[m.publicKey] ?? { status: "waiting", pieces: {}, overall: 0 };
            const isOwn = m.publicKey === run.ownPublicKey;
            return (
              <li key={m.publicKey} className="relay-room-machine">
                <DownloadStatusIcon download={download} />
                <span>{m.displayName}{isOwn ? " (you)" : ""}</span>
                {download.status === "downloading" && (
                  <span className="relay-room-machine-percent">{Math.round(clampPercent(download.overall))}%</span>
                )}
                {download.error && <span className="error"> - {download.error}</span>}
              </li>
            );
          })}
        </ul>
      )}

      {ownPieces.length > 0 && (
        <>
          <h2>Your downloads</h2>
          <div className="progress-bar"><div className="progress-fill" style={{ width: `${clampPercent(run.overall)}%` }} /></div>
          {ownPieces.map(([key, p]) => (
            <div className="download-row" key={key}>
              <div>{p.pieceType}: {p.status}{p.error ? ` - ${p.error}` : ""}</div>
              <div className="progress-bar"><div className="progress-fill" style={{ width: `${clampPercent(p.progress)}%` }} /></div>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
