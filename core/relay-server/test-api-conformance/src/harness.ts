// Config the suite hands every implementation so they all get bootstrapped
// with the same admin credentials/secrets and can be asserted against
// identically - no adapter-specific fixtures leaking into the shared suite.
//
// "local": the relay's own username/password admins (JWT_SECRET +
// INITIAL_ADMIN_*). "oauth": admins come from an OAuth issuer (OAUTH_ISSUER)
// and none of the local admin settings are passed.
// adminApiKey: ADMIN_API_KEY, the bearer key scripts use on the matchmaker
// routes in either mode.
// pluginManifestCommit: PLUGIN_MANIFEST_COMMIT, the relay's plugin pin ("main"
// or a full commit hash). pluginManifestRepo: PLUGIN_MANIFEST_REPO, the git
// clone URL "main" is looked up in.
type CommonHarnessConfig = { adminApiKey?: string, pluginManifestCommit?: string, pluginManifestRepo?: string };

export type LocalAuthHarnessConfig = CommonHarnessConfig & {
  auth: "local";
  jwtSecret: string;
  initialAdmin: { username: string; password: string };
};

export type OAuthHarnessConfig = CommonHarnessConfig & {
  auth: "oauth";
  oauthIssuer: string;
};

export type RelayHarnessConfig = LocalAuthHarnessConfig | OAuthHarnessConfig;

// What every relay-server implementation (cloudflare, single-host, and any
// future one - e.g. a redis/postgres-backed cluster node) needs to provide
// to run the conformance suite against it: a real HTTP/WS endpoint, reached
// exactly the way a real client would. Nothing here is allowed to know how
// the implementation is built.
export interface RelayHarness {
  start(config: RelayHarnessConfig): Promise<{ baseUrl: string }>;
  stop(): Promise<void>;
}
