import { ROSTERLOCK_DOWNLOAD_STATE, RosterLockPeerDownloadUpdate } from "@roster-lock/types";
import { z } from "zod";

const pieceFields = {
  publicKey: z.string(),
  pieceType: z.string(),
  pieceVersions: z.object({ logic: z.string(), media: z.string() }),
};

// A "download-progress" event as the relay forwards it - from another
// machine (or this one, echoed back), so it's validated before it's passed
// on to the client.
export const PeerDownloadUpdateSchema: z.ZodType<RosterLockPeerDownloadUpdate> = z.discriminatedUnion("type", [
  z.object({ ...pieceFields, type: z.literal(ROSTERLOCK_DOWNLOAD_STATE.downloadStart) }),
  z.object({
    ...pieceFields, type: z.literal(ROSTERLOCK_DOWNLOAD_STATE.downloadProgress), progress: z.number(),
  }),
  z.object({ ...pieceFields, type: z.literal(ROSTERLOCK_DOWNLOAD_STATE.downloadValidation) }),
  z.object({ ...pieceFields, type: z.literal(ROSTERLOCK_DOWNLOAD_STATE.downloadFinished) }),
  z.object({ ...pieceFields, type: z.literal(ROSTERLOCK_DOWNLOAD_STATE.downloadFailure), error: z.string() }),
  z.object({ publicKey: z.string(), type: z.literal(ROSTERLOCK_DOWNLOAD_STATE.downloadAllComplete) }),
  z.object({ publicKey: z.string(), type: z.literal(ROSTERLOCK_DOWNLOAD_STATE.downloadFullFailure), error: z.string() }),
]);
