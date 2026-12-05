import semver from "semver";
import { fetchOfficialManifest, OfficialManifest } from "./official-manifest";
import { OFFICIAL_RAW_REPO_URL } from "./constants";

// Relays pin a commit of the official repo; every machine in a room installs
// exactly the plugin versions in plugin-manifest.json at that commit, so they
// all run the same code. The relay only supplies the hash - the machine
// fetches the file from the official repo itself, so a relay can't point it
// at anything roster-lock didn't publish.

export const OFFICIAL_PLUGIN_SCOPE = "@roster-lock/";

export function isCommitHash(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
}

export function manifestUrlAtRef(ref: string, repoUrl: string = OFFICIAL_RAW_REPO_URL){
  return `${repoUrl}/${ref}/plugin-manifest.json`;
}

export class PinnedManifestError extends Error {
  constructor(message: string){
    super(message);
    this.name = "PinnedManifestError";
  }
}

export type PinnedManifestOptions = {
  // Raw-content base of the official repo; overridable for tests.
  repoUrl?: string,
  // How long main's revoked list is reused before fetching it again.
  revokedCacheMs?: number,
};

// A manifest at a commit never changes, so it's fetched once per process.
const manifestsByCommit = new Map<string, Promise<OfficialManifest>>();
let revokedCache: { repoUrl: string, fetchedAt: number, revoked: OfficialManifest["revoked"] } | null = null;

async function latestRevoked(repoUrl: string, maxAgeMs: number){
  if(revokedCache && revokedCache.repoUrl === repoUrl && Date.now() - revokedCache.fetchedAt < maxAgeMs){
    return revokedCache.revoked;
  }
  const main = await fetchOfficialManifest(manifestUrlAtRef("main", repoUrl));
  revokedCache = { repoUrl, fetchedAt: Date.now(), revoked: main.revoked };
  return main.revoked;
}

export async function fetchPinnedManifest(commit: string, options: PinnedManifestOptions = {}): Promise<OfficialManifest> {
  const repoUrl = options.repoUrl ?? OFFICIAL_RAW_REPO_URL;
  if(!isCommitHash(commit)){
    throw new PinnedManifestError(`Plugin manifest commit must be a full 40-character commit hash, got ${JSON.stringify(commit)}`);
  }

  const cacheKey = `${repoUrl}@${commit}`;
  let pending = manifestsByCommit.get(cacheKey);
  if(!pending){
    pending = fetchOfficialManifest(manifestUrlAtRef(commit, repoUrl));
    manifestsByCommit.set(cacheKey, pending);
    pending.catch(() => manifestsByCommit.delete(cacheKey));
  }
  const manifest = await pending;

  for(const packageName of Object.keys(manifest.plugins)){
    if(!packageName.startsWith(OFFICIAL_PLUGIN_SCOPE)){
      throw new PinnedManifestError(`Plugin manifest at ${commit} lists ${packageName}, which isn't an official ${OFFICIAL_PLUGIN_SCOPE} package`);
    }
  }

  // An old commit is fine; one that pins a version since found to be bad
  // isn't. If main can't be reached the pinned manifest is still official,
  // so this warns rather than refusing to play.
  let revoked: OfficialManifest["revoked"];
  try {
    revoked = await latestRevoked(repoUrl, options.revokedCacheMs ?? 5 * 60_000);
  }catch(e){
    console.warn(`Couldn't fetch the latest revoked plugin list, continuing without it: ${(e as Error).message}`);
  }
  for(const [packageName, { version }] of Object.entries(manifest.plugins)){
    const bad = (revoked?.[packageName] ?? []).find((range) => semver.satisfies(version, range));
    if(bad){
      throw new PinnedManifestError(`Plugin manifest at ${commit} pins ${packageName}@${version}, which has been revoked (${bad})`);
    }
  }
  return manifest;
}

export type PluginMismatch = { package: string, installedVersion: string | null, pinnedVersion: string };

// Local and fast: what differs between the installed plugins and a pinned
// manifest. Exact versions - a newer plugin is as much a mismatch as an
// older one, since every machine in the room has to run the same code.
export function comparePluginsToManifest(
  installed: Array<{ package: string, version: string }>,
  manifest: OfficialManifest,
): Array<PluginMismatch> {
  const installedByName = new Map(installed.map((plugin) => [plugin.package, plugin.version]));
  const mismatches: Array<PluginMismatch> = [];
  for(const [packageName, { version }] of Object.entries(manifest.plugins)){
    const installedVersion = installedByName.get(packageName) ?? null;
    if(installedVersion !== version){
      mismatches.push({ package: packageName, installedVersion, pinnedVersion: version });
    }
  }
  return mismatches;
}

// For tests: forget cached manifests and the cached revoked list.
export function resetPinnedManifestCache(){
  manifestsByCommit.clear();
  revokedCache = null;
}
