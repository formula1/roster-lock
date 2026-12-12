import { join } from "path";
import { createProcessHarness, RelayHarness, RelayHarnessConfig } from "@roster-lock/relay-conformance";

const PACKAGE_DIR = join(__dirname, "..");

export function createSingleHostHarness(): RelayHarness {
  return createProcessHarness((port: number, config: RelayHarnessConfig) => {
    // Start from a copy without any admin settings the caller's shell may
    // have, so each mode only sees its own.
    const {
      JWT_SECRET, INITIAL_ADMIN_USERNAME, INITIAL_ADMIN_PASSWORD, OAUTH_ISSUER, ADMIN_API_KEY,
      PLUGIN_MANIFEST_COMMIT, PLUGIN_MANIFEST_REPO, ...baseEnv
    } = process.env;
    return {
      command: "npx",
      args: ["tsx", "src/index.ts"],
      cwd: PACKAGE_DIR,
      env: {
        ...baseEnv,
        PORT: String(port),
        ...(config.auth === "oauth"
          ? { OAUTH_ISSUER: config.oauthIssuer }
          : {
            JWT_SECRET: config.jwtSecret,
            INITIAL_ADMIN_USERNAME: config.initialAdmin.username,
            INITIAL_ADMIN_PASSWORD: config.initialAdmin.password,
          }),
        ...(config.adminApiKey ? { ADMIN_API_KEY: config.adminApiKey } : {}),
        ...(config.pluginManifestCommit ? { PLUGIN_MANIFEST_COMMIT: config.pluginManifestCommit } : {}),
        ...(config.pluginManifestRepo ? { PLUGIN_MANIFEST_REPO: config.pluginManifestRepo } : {}),
      },
    };
  });
}
