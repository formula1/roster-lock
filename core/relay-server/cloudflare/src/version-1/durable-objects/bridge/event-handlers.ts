import { rateGateAllow } from "@roster-lock/utils";
import { getPublicKey, WebSocket } from "./utils";
import { makeBridgeEvent } from "./bridge-compatability";
import { RoomType, WebSocketAttachment } from "../types";

// match-agent throttles each piece's progress ticks to one per 250ms; this
// floor sits a little under that so network jitter doesn't drop well-behaved
// ticks, while a sender that ignores the throttle can't flood every peer.
const PROGRESS_MIN_INTERVAL_MS = 200;
const DOWNLOAD_PROGRESS_TYPE = "download-progress";

// The gate's state lives on the sender's WebSocket attachment rather than in
// module memory, so it survives hibernation without depending on how soon
// the runtime decides to hibernate. serializeAttachment is synchronous and
// isn't a storage write, so doing it per tick is cheap.
function allowProgressTick(sender: WebSocket, key: string){
  const attachment = sender.deserializeAttachment() as WebSocketAttachment | null;
  if(!attachment) throw new Error("Invalid machine");
  const { allowed, state } = rateGateAllow(attachment.progressGate, key, PROGRESS_MIN_INTERVAL_MS);
  sender.serializeAttachment({ ...attachment, progressGate: state } satisfies WebSocketAttachment);
  return allowed;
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
    // Per-socket state, so the sender's publicKey needn't be in the key.
    const key = `${value.pieceType}:${versions.logic}:${versions.media}`;
    if(!allowProgressTick(sender, key)) return;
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
