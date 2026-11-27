
function getEnv(name: string): string {
  const value = process.env[name];
  if(!value) throw new Error(`${name} is not defined`);
  return value;
}

export const PORT = getEnv("PORT");
export const PUBLIC_RELAY_SERVER_URL = getEnv("PUBLIC_RELAY_SERVER_URL");
export const RELAY_SERVER_URL = getEnv("RELAY_SERVER_URL");
// The game coordinator - mandatory. A direct-IP coordinator
// (@roster-lock/direct-ip-coordinator-server) decides how players' machines
// connect a direct-tcp game; this matchmaker never works out an address
// itself. Its relay-server registration (GAME_COORDINATOR_ID: the Relay Room
// service needs one on every create-room call, see core/relay-server's
// room.ts), its CoordinatorType (which of a game launcher's
// supportedConnectionModes it is, e.g. "direct-ip"), and the URL players'
// match-agents connect to it at. This example doesn't stand up its own
// coordinator, it points at one already registered.
export const GAME_COORDINATOR_ID = getEnv("GAME_COORDINATOR_ID");
export const GAME_COORDINATOR_TYPE = getEnv("GAME_COORDINATOR_TYPE");
export const GAME_COORDINATOR_URL = getEnv("GAME_COORDINATOR_URL");
// Bearer token gating the /admin/games routes. Deliberately simple - per the
// design discussion, admins are a trusted party here (they're the ones who
// derived gameConfigSchema locally in the first place), so this is about
// keeping randoms off the endpoint, not defending against a malicious admin.
export const ADMIN_API_KEY = getEnv("ADMIN_API_KEY");
