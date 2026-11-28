import { createKeyedRateGate } from "@roster-lock/utils";
import { getPublicKey, WebSocket } from "./utils";
import { makeBridgeEvent } from "./bridge-compatability";
import { RoomType } from "../types";

// match-agent throttles each piece's progress ticks to one per 250ms; this
// floor sits a little under that so network jitter doesn't drop well-behaved
// ticks, while a sender that ignores the throttle can't flood every peer.
const PROGRESS_MIN_INTERVAL_MS = 200;
const DOWNLOAD_PROGRESS_TYPE = "download-progress";

// In memory, per room: losing it to hibernation only means one extra tick
// gets through, which is harmless.
const progressGates = new WeakMap<RoomType["state"], ReturnType<typeof createKeyedRateGate>>();
function progressGate(room: RoomType){
  let gate = progressGates.get(room.state);
  if(!gate){
    gate = createKeyedRateGate(PROGRESS_MIN_INTERVAL_MS);
    progressGates.set(room.state, gate);
  }
  return gate;
}

export async function handleDownloadProgress(room: RoomType, sender: WebSocket, value: any){
  if(typeof value !== "object" || value === null || Array.isArray(value)) return;
  // Tagged here, from the socket it arrived on, so peers know whose update
  // it is without trusting the sender to say.
  const publicKey = getPublicKey(sender);

  // Only the repeated ticks are rate-limited - start/finished/failure are
  // state changes every peer needs to see.
  if(value.type === DOWNLOAD_PROGRESS_TYPE){
    const versions = value.pieceVersions ?? {};
    const key = `${publicKey}:${value.pieceType}:${versions.logic}:${versions.media}`;
    if(!progressGate(room).allow(key)) return;
  }

  const tagged = { ...value, publicKey };
  // Best-effort broadcast: a peer may have already disconnected (e.g. the
  // room just completed on their side), in which case send() throws. A
  // stale progress event shouldn't be able to fail the whole room.
  await Promise.all(room.state.getWebSockets().map(async (machine)=>{
    try {
      await makeBridgeEvent(room, machine, "download-progress", tagged);
    } catch(e){
      console.error("Failed to send download-progress to a socket", e);
    }
  }));
}
