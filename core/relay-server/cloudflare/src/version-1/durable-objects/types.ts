import { DurableObjectState } from "@cloudflare/workers-types";
import { Env } from "../../types";

export type RoomType = {
  state: DurableObjectState;
  env: Env;
};

export type RoomActions = {
  broadcast: (message: { userId: string; type: string; payload: any }) => void;
  completeRoom: () => void;
}

export type WebSocketAttachment = {
  machineId: string;
  publicKey: string;
  connectedAt: string;
  // rateGateAllow state for this socket's download-progress ticks, keyed by
  // piece. Kept on the attachment so it survives hibernation; pruned to the
  // last window on each tick, so it stays well under the 2KB attachment cap.
  progressGate?: Record<string, number>;
}
