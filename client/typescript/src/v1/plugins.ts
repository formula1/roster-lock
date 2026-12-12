import { runFetch } from "../utils/fetch";
import { ROSTERLOCK_MATCH_AGENT_URL } from "../constants/match-agent";

export type RelayPluginSyncResult = {
  // The relay's pinned commit of the official plugin manifest, or null when
  // the relay doesn't pin one.
  commit: string | null,
  // What the match-agent installed to match it - empty when it already did.
  installed: Array<{ package: string, installedVersion: string | null, pinnedVersion: string }>,
};

// Call when the player joins a matchmaking queue on `relayUrl`: the
// match-agent installs the exact plugin versions that relay pins, so every
// machine in a room runs the same plugin code. Doing it here keeps slow
// installs out of the room's connect timeouts; the room only re-checks.
export async function syncPluginsForRelay(
  relayUrl: string | URL,
  matchAgentAuth: string,
  matchAgentUrl: string | URL = ROSTERLOCK_MATCH_AGENT_URL,
): Promise<RelayPluginSyncResult> {
  const response = await runFetch(matchAgentAuth, new URL("/v1/plugins/sync-relay", matchAgentUrl), {
    method: "POST",
    body: { relayUrl: new URL(relayUrl).origin },
  });
  return await response.json() as RelayPluginSyncResult;
}
