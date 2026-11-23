import { CheckGameLauncherBinaryResponse, EnsureLatestGameLauncherBinaryResponse } from "@roster-lock/types";
import {
  getGameLauncherSettings, getGameLauncherVersion, setGameLauncherSettings, updateGameLauncherBinary,
} from "../api/matchAgent";

// Backs the ensureLatestGameLauncherBinary bridge request: compare the
// configured executable against the plugin's latest supported release, and
// download + switch to it when they differ. Any failure keeps the current
// executable when there is one - a player offline from GitHub can still play
// on what they have.
export async function ensureLatestBinary(
  matchAgentUrl: string, authCode: string, pluginName: string,
): Promise<EnsureLatestGameLauncherBinaryResponse> {
  const settings = await getGameLauncherSettings(matchAgentUrl, authCode, pluginName);
  let current: { title: string, id: string } | null = null;

  if (settings.binaryLocation) {
    try {
      const { local, supported } = await getGameLauncherVersion(matchAgentUrl, authCode, pluginName);
      // Titles, not ids: a local id is the commit the binary was built from,
      // a release's id is its tag's commit, and the two can differ for the
      // same release (see ikemen-go's version.ts).
      if (local.title === supported.title) return { version: local, updated: false };
      current = local;
    } catch {
      // Unreadable local build or no network - try a download anyway.
    }
  }

  try {
    const { binaryLocation } = await updateGameLauncherBinary(matchAgentUrl, authCode, pluginName);
    await setGameLauncherSettings(matchAgentUrl, authCode, pluginName, { ...settings, binaryLocation });
    const { local } = await getGameLauncherVersion(matchAgentUrl, authCode, pluginName);
    return { version: local, updated: true };
  } catch (e) {
    if (!settings.binaryLocation) throw e;
    return { version: current, updated: false, error: (e as Error).message };
  }
}

// Backs checkGameLauncherBinary: versions only, nothing downloaded.
export async function checkBinary(
  matchAgentUrl: string, authCode: string, pluginName: string,
): Promise<CheckGameLauncherBinaryResponse> {
  try {
    const { local, supported } = await getGameLauncherVersion(matchAgentUrl, authCode, pluginName);
    return { current: local, latest: supported };
  } catch (e) {
    return { current: null, latest: null, error: (e as Error).message };
  }
}
