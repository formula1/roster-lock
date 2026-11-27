// The direct-IP coordinator's connection mode (CoordinatorType), and the
// hosting port the network check falls back to when no installed game
// launcher supports it.
export const DIRECT_IP_COORDINATOR = "direct-ip";
export const DEFAULT_HOST_PORT = 7000;

// The direct-ip coordinator used for the pre-matchmaking network check until
// the player picks another. Points at a local dev coordinator; replace with
// the hosted one once it exists.
export const DEFAULT_NETWORK_CHECK_URL = "http://localhost:8792";
