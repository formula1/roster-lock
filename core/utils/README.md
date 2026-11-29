# @roster-lock/utils

Shared helpers for Roster Lock packages: crypto (signatures, encryption),
string/hex conversion, canonical JSON, data structures.

## Symmetric signing keys

`SIGNATURE.SYMMETRIC` (HMAC-SHA256) takes a `SymmetricSignatureKey`. In
production that's **32 bytes written as 64 hex characters**, which is what
`SIGNATURE.SYMMETRIC.generateKey()` produces. Generate one from a shell with:

```sh
openssl rand -hex 32
```

How the signer reads a key:

- **64 hex characters** (either case): hex-decoded to 32 bytes.
- **Any other non-empty string**, such as `not so secret`: used as its UTF-8
  bytes. HMAC accepts a key of any length, so this signs and verifies
  correctly. It's only as strong as the string, which is fine for
  development.
- **Empty**: throws.

Where a service loads a key from env or config, it calls
`SIGNATURE.SYMMETRIC.checkKey(value, { name, production })`
(`checkSymmetricSignatureKey`):

- missing or empty: throws.
- not 64 hex characters, `production: true`: throws.
- not 64 hex characters, `production: false`: warns once per `name`, then
  returns the key as-is.

The services in this repo pass `production: process.env.NODE_ENV ===
"production"` (Node) or `env.ENVIRONMENT === "production"` (Cloudflare
Workers). Node services call it at startup. Workers only get `env` per
request, so they call it from a middleware on the first request each
isolate serves, before routing.

### Environment variables that hold one

| Variable | Read by | Must match |
| --- | --- | --- |
| `JWT_SECRET` | relay-server (cloudflare and single-host) - signs admin JWTs | nothing; per deployment |
| `COORDINATOR_API_KEY` | game coordinators: `direct-ip-coordinator` server, `examples/full-local` game-server - verifies relay webhooks | the matchmaker's copy below |
| `COORDINATOR_API_KEY` | `examples/full-local` matchmaking - derives per-room webhook keys | the coordinator's `COORDINATOR_API_KEY` |
| `IKEMEN_COORDINATOR_API_KEY` | `examples/mugen` titled-room (matchmaker) - derives per-room webhook keys | direct-ip-coordinator's `COORDINATOR_API_KEY` |

The coordinator api key is never sent to the relay. For each room the
matchmaker sends a key derived from it (`ROOM_WEBHOOK_KEY.derive` in
`@roster-lock/room-utils`), and the coordinator re-derives that key from
the webhook body to check the relay's signature. The derived key is also a
64-hex `SymmetricSignatureKey`, and the relay's create-room route checks
that format.

Not covered here: `COORDINATOR_SIGNING_KEY` (direct-ip-coordinator) is an
Ed25519 private key for `SIGNATURE.ASYMMETRIC`, not an HMAC key, and the
`JWT_SECRET` in `examples/services/auth-*` goes to `jsonwebtoken`, which takes
any string.
