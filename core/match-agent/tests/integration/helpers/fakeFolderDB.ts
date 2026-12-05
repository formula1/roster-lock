import { Readable } from "node:stream";
import { RosterLockV1Config, RosterLockPiece } from "@roster-lock/types";
import { IFolderDB } from "../../../src/handle-room/version-1/globals/FolderDB";
import { ProgressHandlers } from "../../../src/handle-room/version-1/handleDownloads/types";

// handleDownloads/DownloadTracker's job is orchestration (required-piece
// recursion, dedup, results-map building) - the actual file transfer is
// @roster-lock/plugin-runtime's concern. This fake resolves instantly and
// just records what it was asked to fetch, so tests can assert on the
// orchestration without a real download source.
export class FakeFolderDB implements IFolderDB {
  public calls: Array<{ pieceType: string, pieceId: string }> = [];

  async ensurePieceExists(
    _lockConfig: RosterLockV1Config["engine"],
    pieceType: string,
    selectedPiece: RosterLockPiece,
    _progressHandlers: ProgressHandlers,
  ): ReturnType<IFolderDB["ensurePieceExists"]> {
    this.calls.push({ pieceType, pieceId: selectedPiece.id });
    return { folder: `/fake/${pieceType}/${selectedPiece.id}`, origin: "downloaded" };
  }

  async *getFilesofAsset(): AsyncIterable<string> {}

  async getPieceFileContents(): ReturnType<IFolderDB["getPieceFileContents"]> {
    throw new Error("not implemented in FakeFolderDB");
  }

  async listPieces(): ReturnType<IFolderDB["listPieces"]> {
    throw new Error("not implemented in FakeFolderDB");
  }

  async searchPieces(): ReturnType<IFolderDB["searchPieces"]>{
    throw new Error("not implemented in FakeFolderDB");
  }

  async recordBinaryDownloaded(): ReturnType<IFolderDB["recordBinaryDownloaded"]>{
    throw new Error("not implemented in FakeFolderDB");
  }

  async recordBinaryUsed(): ReturnType<IFolderDB["recordBinaryUsed"]>{
    throw new Error("not implemented in FakeFolderDB");
  }

  async getBinaryUsageFor(): ReturnType<IFolderDB["getBinaryUsageFor"]>{
    throw new Error("not implemented in FakeFolderDB");
  }

  async removeBinaryUsage(): ReturnType<IFolderDB["removeBinaryUsage"]>{
    throw new Error("not implemented in FakeFolderDB");
  }
}
