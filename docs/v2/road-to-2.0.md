# Road to Roster Lock 2.0

Status: draft checklist, 2026-12-09.

Roster Lock is in **beta** until 2.0. Until then, anything can still change
without a migration path. 2.0 is the promise that the contracts below stay
stable, and that an agent or plugin built for 2.0 keeps working with
other 2.x pieces.

"2.0" here is the **product** release, not a package version. Packages keep
their own semver (`@roster-lock/types` and `@roster-lock/utils` are already
on 2.x). Each contract in section 4 gets its own version number, and 2.0
is the point where those versions start promising compatibility.

---

## 1. Version model: plugins follow latest

Replaces commit pinning (`PLUGIN_MANIFEST_COMMIT`), which was a stopgap
for machines in a room running different plugin code.

- [ ] `plugin-manifest.json` lists official plugin **names** (and optional
      priority), not versions.
- [ ] Startup and queue join update each listed plugin to the newest
      version **compatible with the local agent** (see section 3), not
      npm `latest` blindly.
- [ ] Rooms negotiate plugin versions: machines exchange what they run,
      and any machine that's behind updates to the highest version
      reported. Before installing, it checks npm to confirm that version
      exists rather than trusting another machine. If it can't get there,
      it fails with a clear error. Version only ever moves forward, so a
      publish mid-rollout settles instead of causing a selection mismatch.
- [ ] Remove commit pinning: `PLUGIN_MANIFEST_COMMIT`, the relay
      `plugin-manifest` endpoints, the check against main, and their
      conformance tests. Update `room-protocol-v1.md` and `rust-sdk.md`.
- [ ] Bad releases are handled by publishing a fixed version (plus
      `npm deprecate`), not by a revoked list.
- [ ] Game launchers are installed on demand. The manifest lists them,
      but sync only updates launchers that are already installed and never
      installs a missing one. Installing a launcher is the matchmaker's
      call (`installGameLauncherPlugin`, which opens the `binaryLocation`
      lightbox), and it installs the version the room negotiated, not
      whatever npm calls latest. Today's sync installs every manifest
      entry, launchers included, and `installGameLauncherPlugin` installs
      without a version.
- [ ] Commit pinning has to be gone before any plugin release that needs a
      newer agent ships. A pinned manifest can name a plugin version that
      an older agent can't run, and nothing checks for that today.

## 2. Keeping match-agent up to date

The agent doesn't update itself in place. A running process replacing its
own code, global npm permissions and portable drives all make that
fragile.

- [ ] Desktop app: Tauri shell with the Tauri updater, supervising the
      Node sidecar (design: `tauri-match-agent.md`).
- [ ] CLI (npm install): at startup, check npm for a newer match-agent
      and show an "update available" notice. Don't auto-install.
- [ ] Portable/USB installs: prompt instead of updating in place.
- [ ] Relays advertise a minimum agent/protocol version. A machine below it
      is refused with "update match-agent", before it joins a room.
- [ ] The minimum agent version comes from `plugin-manifest.json` on the
      official repo's main branch (`minimumAgentVersion`), so a security
      fix applies everywhere as soon as main changes, without waiting for
      every relay operator to redeploy. A relay can still set a higher
      minimum of its own.
- [ ] Revoked agent versions: main's manifest also holds `revokedAgent`
      semver ranges, so a release with a vulnerability can be blocked
      without making everyone move to the newest version. Unlike plugins,
      the agent doesn't update itself, so publishing a fixed version isn't
      enough on its own.
- [ ] A machine refused for its agent version is told why (too old or
      revoked) and what to do about it, in both the desktop app and the
      CLI.

## 3. Plugins and the agent stay compatible

Seeding is the first case: a download plugin that can seed needs agent
support too.

- [ ] Plugins declare the agent API they need: a `peerDependencies` range on
      `@roster-lock/plugin-runtime`, or a `roster-lock.hostApi` version.
      Install picks the newest plugin version that fits.
- [ ] Capabilities: the agent advertises optional features (e.g. `seed`),
      and plugins only use them when present. Old agent + new plugin still
      works, just without the new feature.
- [ ] Seeding for download plugins (torrent first).

## 4. Stable contracts

Each one gets an explicit version and a compatibility promise at 2.0.

- [ ] Room protocol (`room-protocol-v1.md`, currently a draft).
- [ ] Plugin API, per plugin type (download, untrusted script/config,
      game-launcher, piece-selection-sort).
- [ ] Plugin manifest format (after section 1).
- [ ] Lock config schema (`RosterLockV1Config`).
- [ ] Rust SDK surface (`rust-sdk.md`), if it ships with 2.0. Decide.

## 5. First run and reliability

- [ ] Offline first run: ship the official plugin set in the bundle and
      update it from the manifest later (`tauri-match-agent.md`).
- [ ] Plugin sync installs what it can and reports every failure, instead
      of stopping at the first one.
- [ ] Open room/matchmaking bugs in `docs/issues.md` (backing out of a room
      or selection, room not updating on enter/select, start). Check which
      are still open.

## 6. Decide before 2.0

Not yet sorted into "required" or "later":

- [ ] Selection presets (deferred until asked).
- [ ] `players-teams.md`, `configuration-per-piece.md`, `required-enum.md`,
      `piece-meta.md`: in 2.0 or after?
- [ ] Self-hosted / arcade / USB distribution of plugins.
