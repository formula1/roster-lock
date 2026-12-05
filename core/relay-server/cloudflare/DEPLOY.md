# Deploying the Relay Server to Cloudflare Workers

This package deploys as a Cloudflare Worker via `wrangler deploy`. **Docker is
not part of this path** — the `Dockerfile` in this directory runs
`wrangler dev` to simulate a Worker locally (used by the full-local example's
integration tests), it does not produce anything Cloudflare runs. Actual
publishing happens straight from a checkout of this monorepo (your machine or
a CI runner), where `wrangler deploy` bundles the Worker with esbuild and
uploads a single script — no container involved.

## How `@roster-lock/utils` gets included

`@roster-lock/utils` is a `file:../../utils` workspace dependency. `pnpm install`
symlinks `node_modules/@roster-lock/utils` to `core/utils` and runs its
`prepare` script (`tsc`) so `core/utils/dist/index.js` exists. When you run
`wrangler deploy`, its esbuild bundler follows that symlink and inlines the
built utils code into the uploaded Worker script, the same way it inlines
`hono` and `zod`. There's nothing extra to configure — just make sure:

- You run `pnpm install` from the **repo root** (or `pnpm install --filter @roster-lock/server...`)
  before deploying, so the workspace link and the utils build both exist.
- You deploy from a full checkout of the monorepo (not a copy of just
  `core/relay-server`) — `wrangler deploy` needs `core/utils` on disk to
  resolve the symlink.

## Prerequisites

1. A Cloudflare account with Workers, Durable Objects, and D1 enabled.
2. Auth: `npx wrangler login` locally, or a `CLOUDFLARE_API_TOKEN` env var in CI
   (Workers Scripts: Edit, D1: Edit permissions).
3. `pnpm install` from the repo root.

## Your deployment's config

`wrangler.toml` here is the development config (`wrangler dev`, the Docker
image). A real deployment brings its own: either add an `[env.<name>]` to a
copy of it, or keep a separate config file and pass it with `--config`.
Roster Lock's own production config lives in the website repo
(`deploy/match-lock/relay-server.wrangler.toml`), whose deploy script copies
it next to this package and runs `wrangler deploy --config` - nothing about
that deployment is in this repo.

Whichever you choose, wrangler environments and separate configs don't
inherit this file's `[vars]` or bindings, so declare them all: the `ROOM`
Durable Object (with its `[[migrations]]`), the `DB` D1 database, the
`CLIENT_ASSETS` assets binding (`directory = "../client-admin/dist"`,
`not_found_handling = "single-page-application"`) and `ENVIRONMENT =
"production"`.

## One-time setup

### 1. Create the D1 database

```sh
cd core/relay-server/cloudflare
npx wrangler d1 create <your-relay-db>
```

Put the returned `database_id` in your config's `[[d1_databases]]` (binding
`DB`), then apply the schema:

```sh
npx wrangler d1 execute <your-relay-db> --config <your-config> --remote \
  --file=./src/version-1/schema/tables.sql
```

### 2. Choose how admins sign in

- **An OAuth issuer** (what Roster Lock does): set `OAUTH_ISSUER` (https) in
  your config's vars. Admins are the accounts the issuer's userinfo reports
  as role `"admin"`; `/api/v1/admin/*` 404s, and `JWT_SECRET` /
  `INITIAL_ADMIN_*` aren't used. Register the admin client with the issuer
  (redirect URI `https://<relay-host>/oauth/callback`) and build it against
  the issuer: `VITE_OAUTH_ISSUER=<issuer> [VITE_OAUTH_CLIENT_ID=<id>] pnpm
  run build:client` (the client id defaults to `relay-admin`).
- **The relay's own accounts**: set these as secrets, never in the config
  file:

```sh
npx wrangler secret put JWT_SECRET --config <your-config>
npx wrangler secret put INITIAL_ADMIN_USERNAME --config <your-config>
npx wrangler secret put INITIAL_ADMIN_PASSWORD --config <your-config>
```

In production (`ENVIRONMENT = "production"`), `JWT_SECRET` must be 64 hex
characters (32 bytes): `openssl rand -hex 32`. Any other format makes admin
login fail; outside production it only logs a warning (see
`core/utils/README.md`, "Symmetric signing keys").

Optionally, `ADMIN_API_KEY` (64 hex characters, a secret too) is a bearer
key scripts can use on `/api/v1/matchmaker` in either mode.

## Deploying

```sh
cd core/relay-server/cloudflare
pnpm run build:client
npx wrangler deploy --config <your-config>
```

`pnpm run deploy` deploys this development config as-is - only useful for a
throwaway test worker (its D1 `database_id` is a local placeholder).

## Verifying

```sh
npx wrangler tail --config <your-config>   # stream logs
```

Hit the deployed URL (shown after `wrangler deploy`) and confirm the API and
the admin client both respond, then sign in as an admin.
