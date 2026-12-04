// ADMIN_API_KEY: an optional credential for scripts that manage
// matchmakers (e.g. the website's init step), which can't sign in through
// a browser. Sent as `Authorization: Bearer <key>` and accepted on the
// matchmaker routes in either auth mode. It isn't an admin account, so the
// local /admin routes don't take it.
//
// Kept identical to cloudflare/src/version-1/router/admins/api-key.ts.

/** The `sub` a request authenticated by the API key carries. */
export const API_KEY_SUBJECT = "admin-api-key";

async function sha256(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

// Compares digests, so the time taken doesn't depend on how much of the
// key a guess got right (or on its length).
export async function matchesApiKey(apiKey: string | undefined, authorization: string | undefined): Promise<boolean> {
  if (!apiKey || !authorization?.startsWith("Bearer ")) return false;
  const [expected, given] = await Promise.all([sha256(apiKey), sha256(authorization.slice(7))]);
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= expected[i] ^ given[i];
  return difference === 0;
}
