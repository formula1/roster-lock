import type { DurableObjectNamespace, D1Database, Fetcher } from "@cloudflare/workers-types";

export interface Env {
  ROOM_SESSION: DurableObjectNamespace;
  // "production" makes IKEMEN_COORDINATOR_API_KEY's format check strict
  // (see game-launchers.ts gameCoordinatorFor).
  ENVIRONMENT?: string;
  AUTH_SERVICE_URL?: string;
  DB: D1Database;
  // Static assets binding for serving titled-room/client's built React app
  // (see wrangler.toml's [assets] and index.ts's catch-all route) - mirrors
  // core/relay-server/cloudflare's CLIENT_ASSETS binding for client-admin.
  CLIENT_ASSETS: Fetcher;
  // Fixed, deployment-known address of the relay server rooms actually run
  // on once started - never client-supplied (a client could otherwise point
  // participants at a relay server this matchmaker never vouched for). Used
  // for this worker's own server-to-server calls to the relay (relay-client.ts).
  RELAY_SERVER_URL?: string;
  // What RoomSession broadcasts to clients as the relay to connect to -
  // separate from RELAY_SERVER_URL because the two can differ (a
  // docker-internal hostname this worker reaches directly vs. a
  // localhost/public address a browser client needs instead - see
  // examples/mugen's internal-urls.env for exactly this split). Falls back
  // to RELAY_SERVER_URL when unset, for deployments where they're the same.
  PUBLIC_RELAY_SERVER_URL?: string;
  // This matchmaker's own signing identity, used to prove create-room calls
  // to the relay server come from a legitimate, admin-registered matchmaker
  // (see core/relay-server's matchmakers table). Provisioned as Worker
  // secrets (`wrangler secret put`), not generated-and-persisted-to-disk -
  // Workers has no local filesystem to persist a generated keypair to across restarts.
  MATCHMAKER_PUBLIC_KEY?: string;
  MATCHMAKER_SECRET_KEY?: string;
  // ikemen-go's game coordinator (a direct-IP coordinator,
  // @roster-lock/direct-ip-coordinator-server) - deployment-configured env
  // vars, not admin-managed (see game-launchers.ts's gameCoordinatorFor).
  // The relay server doesn't register coordinators - this matchmaker names
  // its own in each create-room call: IKEMEN_COORDINATOR_WEBHOOK_URL is the
  // base URL the relay POSTs room-complete/room-failure webhooks to, and
  // IKEMEN_COORDINATOR_API_KEY the api key shared with the coordinator - the
  // relay never gets it, only a per-room key derived from it to sign those
  // webhooks with (see relayCoordinatorFor). IKEMEN_COORDINATOR_TYPE is
  // which kind it is (one of ikemen-go's
  // supportedConnectionModes, e.g. "direct-ip") - the matchmaker's choice,
  // so a deployment can run, say, a ranked one through a different
  // coordinator; IKEMEN_COORDINATOR_URL the URL players' match-agents
  // connect to. All required - without them rooms can't be created (see
  // gameCoordinatorFor).
  IKEMEN_COORDINATOR_TYPE?: string;
  IKEMEN_COORDINATOR_URL?: string;
  IKEMEN_COORDINATOR_WEBHOOK_URL?: string;
  IKEMEN_COORDINATOR_API_KEY?: string;
}

// Opaque login-identity string handed back by whichever auth backend a
// deployment uses - a real email for examples/services/auth-validated, a
// bare username for examples/services/auth-naive. titled-room never
// interprets or validates its format, only displays/broadcasts it.
export interface PublicUserProfile {
  id: string;
  identifier: string;
  // Included in /auth/verify's real response (see
  // examples/services/auth-validated) even though it's optional here - a
  // brand new account may not have set one yet via /auth/set-display-name.
  displayName?: string;
  playerCount: number;
  publicKey?: string;
  // Only auth-validated's /auth/verify returns this - auth-naive has
  // nothing to validate, so it's absent rather than always-true there.
  validated?: boolean;
}

export interface RoomParticipant {
  userId: string;
  identifier: string;
  // Client-supplied at join/create time (see schema.ts) - distinct from
  // auth identity, since one account can join from more than one machine,
  // and relay-server's room machines are keyed by machineId, not userId.
  machineId: string;
  displayName?: string;
  playerCount: number;
  publicKey?: string;
  ready: boolean;
  joinedAt: string;
}

export interface RoomData {
  id: string;
  title: string;
  hostUserId: string;
  gameLauncherPlugin: string;
  rosterConfig: any;
  gameConfig: any;
  maxPlayers: number;
  minPlayers: number;
  status: "waiting" | "starting" | "started" | "destroyed";
  createdAt: string;
  participants: Record<string, RoomParticipant>;
}
