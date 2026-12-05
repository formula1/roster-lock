import { useMemo } from "react";
import { relayOptions } from "../config";

// The pages ask for "the signed-in user" to get a token. Signing in is the
// host's job (the admin app, or the relay's own standalone shell); this
// only reads the token the host hands createRelayAdmin. The object is kept
// stable per token - pages list it as an effect dependency.
export function useUser(): { user: { token: string } | null } {
  const token = relayOptions().useToken();
  const user = useMemo(() => (token ? { token } : null), [token]);
  return { user };
}
