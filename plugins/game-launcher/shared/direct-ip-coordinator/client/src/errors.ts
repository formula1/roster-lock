// Where connecting two players' machines broke, carried as
// ConnectionFailedError's `stage` (@roster-lock/types), so a matchmaker can
// tell a player's network problem (tunnel) from a service problem
// (coordinator) - only the former is a player's fault.
import { ConnectionFailedError as BaseConnectionFailedError } from "@roster-lock/types";

export type ConnectionFailureStage = "coordinator" | "pairing" | "webrtc";

export class ConnectionFailedError extends BaseConnectionFailedError<ConnectionFailureStage> {}
