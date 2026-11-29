
export enum ROSTERLOCK_DOWNLOAD_STATE {
  downloadStart = "download-start",
  downloadProgress = "download-progress",
  downloadValidation = "download-validation",
  downloadFinished = "download-finished",
  downloadFailure = "download-failure",

  downloadAllComplete = "download-all-complete",
  downloadFullFailure = "download-full-fail",
}

export type RosterLockDownloadUpdate = (
  | {
    type: ROSTERLOCK_DOWNLOAD_STATE.downloadStart,
    pieceType: string,
    pieceVersions: { logic: string, media: string },
  }
  | {
    type: ROSTERLOCK_DOWNLOAD_STATE.downloadProgress,
    pieceType: string,
    pieceVersions: { logic: string, media: string },
    progress: number,
  }
  | {
    type: ROSTERLOCK_DOWNLOAD_STATE.downloadValidation,
    pieceType: string,
    pieceVersions: { logic: string, media: string },
  }
  | {
    type: ROSTERLOCK_DOWNLOAD_STATE.downloadFinished,
    pieceType: string,
    pieceVersions: { logic: string, media: string },
  }
  | {
    type: ROSTERLOCK_DOWNLOAD_STATE.downloadFailure,
    pieceType: string,
    pieceVersions: { logic: string, media: string },
    error: string,
  }
  | {
    type: ROSTERLOCK_DOWNLOAD_STATE.downloadAllComplete,
  }
  | {
    type: ROSTERLOCK_DOWNLOAD_STATE.downloadFullFailure,
    error: string,
  }
)


// A RosterLockDownloadUpdate as the relay forwards it to every machine in the
// room (the sender included). `publicKey` is the machine the update is about,
// stamped by the relay from the socket it arrived on - never self-reported by
// the sender, so it can't be spoofed or left out.
export type RosterLockPeerDownloadUpdate = RosterLockDownloadUpdate & { publicKey: string };

// Download keys for one piece: the per-piece updates in RosterLockDownloadUpdate
// share it, the room-wide ones (downloadAllComplete / downloadFullFailure)
// have none.
export function rosterLockDownloadPieceKey(update: RosterLockDownloadUpdate): string | null {
  if(!("pieceType" in update)) return null;
  return `${update.pieceType}:${update.pieceVersions.logic}:${update.pieceVersions.media}`;
}
