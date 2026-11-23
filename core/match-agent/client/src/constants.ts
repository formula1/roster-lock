// The TCP port direct-TCP games (ikemen-go) listen on when this machine
// hosts - what the network check asks about, and what players forward.
export const DIRECT_TCP_PORT = 7000;

// The direct-ip coordinator used for the pre-matchmaking network check until
// the player picks another. Points at a local dev coordinator; replace with
// the hosted one once it exists.
export const DEFAULT_NETWORK_CHECK_URL = "http://localhost:8792";
