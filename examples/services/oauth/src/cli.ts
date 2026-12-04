import { startOAuthServer } from "./node.js";
import { OAuthClientRegistration, OAuthUser } from "./server.js";

// Standalone local issuer, e.g. for relay-server with OAUTH_ISSUER and the
// relay client-admin's OAuth login:
//
//   OAUTH_PORT=8790 \
//   OAUTH_USERS="admin:admin,alice:user,mallory:banned/user" \
//   OAUTH_CLIENTS="relay-admin=http://localhost:5173/oauth/callback" \
//   pnpm --filter @roster-lock/example-oauth-server start
//
// OAUTH_USERS: name:role[/baseRole], comma separated.
// OAUTH_CLIENTS: id=redirectUri[|redirectUri...], semicolon separated.

function parseUsers(value: string): Record<string, OAuthUser> {
  const users: Record<string, OAuthUser> = {};
  for (const entry of value.split(",").map((s) => s.trim()).filter(Boolean)) {
    const [name, roles] = entry.split(":");
    const [role, baseRole] = (roles ?? "user").split("/");
    users[name] = { role, ...(baseRole && { baseRole }) };
  }
  return users;
}

function parseClients(value: string): Record<string, OAuthClientRegistration> {
  const clients: Record<string, OAuthClientRegistration> = {};
  for (const entry of value.split(";").map((s) => s.trim()).filter(Boolean)) {
    const [id, uris] = entry.split("=");
    clients[id] = { redirectUris: (uris ?? "").split("|").filter(Boolean) };
  }
  return clients;
}

const server = await startOAuthServer({
  port: Number.parseInt(process.env.OAUTH_PORT ?? "8790", 10),
  host: process.env.OAUTH_HOST ?? "0.0.0.0",
  issuer: process.env.OAUTH_ISSUER || `http://localhost:${process.env.OAUTH_PORT ?? "8790"}`,
  users: parseUsers(process.env.OAUTH_USERS ?? "admin:admin,alice:user,mallory:banned/user"),
  clients: parseClients(process.env.OAUTH_CLIENTS ?? "relay-admin=http://localhost:5173/oauth/callback"),
});

console.log(`example OAuth server: ${server.issuer}`);
console.log(`metadata: ${server.issuer}/.well-known/oauth-authorization-server`);
