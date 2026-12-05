import { Env } from './types';

// The relay's plugin pin. Only a full commit hash: a branch name would move,
// and a short hash could become ambiguous - every machine has to fetch
// exactly the same file.
export function pluginManifestCommit(env: Env): string | null {
  const commit = env.PLUGIN_MANIFEST_COMMIT;
  if (!commit) return null;
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    throw new Error(`PLUGIN_MANIFEST_COMMIT must be a full 40-character lowercase commit hash, got "${commit}"`);
  }
  return commit;
}
