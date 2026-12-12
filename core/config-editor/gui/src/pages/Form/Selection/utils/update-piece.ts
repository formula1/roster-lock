import { RosterLockV1Config } from "@roster-lock/types";

export function updatePiece(
  oldRosterLock: RosterLockV1Config,
  pieceType: string,
  pieceConfig: RosterLockV1Config["selection"]["piece"][string]
): RosterLockV1Config {
  return {
    ...oldRosterLock,
    selection: {
      ...oldRosterLock.selection,
      piece: {
        ...oldRosterLock.selection.piece,
        [pieceType]: pieceConfig,
      },
    },
  };
}

export function removePiece(
  oldRosterLock: RosterLockV1Config,
  pieceType: string,
): RosterLockV1Config {
  const { [pieceType]: _removed, ...piece } = oldRosterLock.selection.piece;
  return {
    ...oldRosterLock,
    selection: { ...oldRosterLock.selection, piece },
  };
}
