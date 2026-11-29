# @roster-lock/utils

Shared helpers for Roster Lock packages: crypto (signatures, encryption),
string/hex conversion, canonical JSON, data structures.

## Symmetric signing keys

`SIGNATURE.SYMMETRIC` (HMAC-SHA256) takes a `SymmetricSignatureKey`: **32
bytes written as 64 hex characters**, which is what `SIGNATURE.SYMMETRIC.generateKey()`
produces. Generate one from a shell with:

```sh
openssl rand -hex 32
```

A key is hex-decoded before use, so it has to be hex. A string like `my-secret`
or a passphrase would decode to mostly zero bytes - a key far weaker than it
looks - so `createSignature`/`verifySignature` throw on any key that isn't 64
hex characters instead of signing with it. Upper- or lower-case hex both
work. Use `SIGNATURE.SYMMETRIC.isKey` / `assertKey` (or
`isSymmetricSignatureKey` / `assertSymmetricSignatureKey`) to check a key
where it's loaded, so a bad config fails at startup rather than on the
first request.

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
