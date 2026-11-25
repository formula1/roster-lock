// Thrown when two players' machines couldn't be connected. `stage` says where
// it broke, so a matchmaker can tell a player's network problem (tunnel) from
// a service problem (coordinator) - only the former is a player's fault.
// Checked by `code`, not instanceof: callers may hold a different copy of
// this package.
export type ConnectionFailureStage = "coordinator" | "pairing" | "webrtc";

export class ConnectionFailedError extends Error {
  readonly code = "connection_failed";
  constructor(message: string, readonly stage: ConnectionFailureStage) {
    super(message);
    this.name = "ConnectionFailedError";
  }
}

export function isConnectionFailedError(error: unknown): error is ConnectionFailedError {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "connection_failed";
}
