
import { PlayerId, PieceType, PieceId } from "../../shared";
import { SelectedPiece } from "../shared";

export * from "./download-event";

export type SharedSelection = {
  type: "shared",
  value: Array<SelectedPiece>,
};
export type PersonalSelection = {
  type: "personal",
  value: Record<PlayerId, Array<SelectedPiece>>,
};

export type FinalSelection = Record<PieceType, (
  | SharedSelection
  | PersonalSelection
)>;

// Where a piece's folder came from for this request:
// - "indexed": it was already complete in the local piece store
// - "bundled": it came from content the game shipped with (Rust SDK only for now)
// - "downloaded": it was fetched during this request (including joining a
//   download another room had already started)
export type PieceOrigin = "indexed" | "bundled" | "downloaded";

export type DownloadResult = {
  pieceType: PieceType,
  pieceId: PieceId,
  pieceVersions: { logic: string, media: string },
  folder: string,
  origin: PieceOrigin,
}

export type DownloadResultsMap = Record<PieceType, Record<PieceId, DownloadResult>>;

export type RosterLockV1SyncDLResult = {
  finalSelection: FinalSelection,
  downloadResults: DownloadResultsMap,
}

