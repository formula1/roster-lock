import { createBranchHeadResolver } from "@roster-lock/utils";
import { getPluginManifestPinSetting } from "./globals";
import { HTTPError } from "./utils/http-router";

// The commit new rooms pin (see getPluginManifestPinSetting). Following main
// means asking the repo which commit main points at, reused for a minute.
// Machines refuse a pin whose manifest doesn't match main's, so following
// main needs no restart every time the manifest changes. Each room copies the
// commit when it's created, so all its machines fetch exactly the same file
// even if main moves mid-room.

const MAIN_MAX_AGE_MS = 60_000;

let mainResolver: { repoUrl: string, resolve: () => Promise<string> } | undefined;

export async function getPluginManifestCommit(): Promise<string | null> {
  const setting = getPluginManifestPinSetting();
  if (setting.kind === "off") return null;
  if (setting.kind === "fixed") return setting.commit;
  if (mainResolver?.repoUrl !== setting.repoUrl) {
    mainResolver = {
      repoUrl: setting.repoUrl,
      resolve: createBranchHeadResolver({ repoUrl: setting.repoUrl, branch: "main", maxAgeMs: MAIN_MAX_AGE_MS }),
    };
  }
  try {
    return await mainResolver.resolve();
  } catch (e) {
    throw new HTTPError(503, `Couldn't look up the plugin manifest commit on main: ${(e as Error).message}`);
  }
}
