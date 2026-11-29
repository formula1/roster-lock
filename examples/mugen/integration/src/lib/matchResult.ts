import * as path from "node:path";
import { readdir } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { GameProcessSummary, listGameProcesses } from "./matchAgentGameLauncher";

// Waits for this agent's game for `relayRoomId` to end and report a result -
// the player has to actually play the match, so there's no short timeout.
export async function waitForGameResult(
  matchAgentUrl: string, authCode: string, relayRoomId: string, timeoutMs: number,
): Promise<GameProcessSummary> {
  const deadline = Date.now() + timeoutMs;
  let exitedAt: number | null = null;
  while (Date.now() < deadline) {
    const game = (await listGameProcesses(matchAgentUrl, authCode)).find((p) => p.relayRoomId === relayRoomId);
    if (game?.result) return game;
    // A game reports its result as it exits (ikemen-go reads its own result
    // log); give it a moment after exiting before calling it missing.
    if (game?.exited) {
      exitedAt ??= Date.now();
      if (Date.now() - exitedAt > 15_000) {
        throw new Error(`The game exited (code ${game.exited.code}) without reporting a result`);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(`No result for relay room ${relayRoomId} within ${Math.round(timeoutMs / 60_000)} minutes`);
}

export type RecordedStats = { games: number, wins: number };

// What highest-winrate-locally recorded under this agent's plugin folder
// (data/<plugin package>/stats.sqlite3 - plugin-runtime's PieceSort.dataDirFor), summed over every piece: games counted when
// the player's selection was set, wins added when one of the player's own
// users won.
export async function readRecordedStats(pluginFolder: string): Promise<RecordedStats | null> {
  const file = await findFile(path.join(pluginFolder, "data"), "stats.sqlite3").catch(() => null);
  if (!file) return null;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const row = db.prepare("SELECT COALESCE(SUM(games), 0) AS games, COALESCE(SUM(wins), 0) AS wins FROM results")
      .get() as { games: number, wins: number };
    return { games: Number(row.games), wins: Number(row.wins) };
  } finally {
    db.close();
  }
}

async function findFile(dir: string, name: string): Promise<string | null> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  const entry = entries.find((e) => e.isFile() && e.name === name);
  return entry ? path.join(entry.parentPath, entry.name) : null;
}
