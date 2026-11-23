import { RosterLockV1Config } from "../../lock";
import { UserSelection } from "../../request";
import { GameEndedResult } from "../game-launcher";

// The wire protocol between a matchmaker UI (loaded in an <iframe>, e.g.
// examples/mugen/services/titled-room/client) and its host shell (e.g.
// core/match-agent/client), carried over a postMessage-backed MessageBridge
// (@roster-lock/utils). Requests are all iframe -> host. The host only
// initiates events (matchStatus, trustedResult) - status pushes about a match
// the guest already started, so a matchmaker that stays open while the game
// runs can follow along.
// MessageBridge itself is untyped (see its own docs) - these
// types exist purely so both sides' thin bridge wrapper modules agree on
// shape, not because MessageBridge enforces it.
//
// Deliberately excludes any raw-signing/private-key primitive for the host's
// own identity - titled-room (the first matchmaker built against this
// protocol) uses JWT/bearer auth, not signatures, so nothing needs one yet.
// A future signature-auth matchmaker would need a new request added here,
// not a workaround. (InitiateRelayEvent["machine"] goes the other way: a
// keypair the matchmaker minted for one match, never the host's own.)

// installGameLauncherPlugin(pluginName) - host installs the plugin package and
// opens a lightbox that also lets the user finish local config
// (binaryLocation) before resolving.
export type InstallGameLauncherPluginRequest = { pluginName: string };
export type InstallGameLauncherPluginResponse = {};

// getInstalledGameLauncherPlugins() - what game-launcher plugins this machine
// already has installed, so a matchmaker's room UI can tell a user "you
// don't have this one yet" without ever touching match-agent itself.
// gameConfigSchema is included so a matchmaker can render the room-shared
// settings a game launcher needs (e.g. ikemen-go's teamMode/roundTime/rounds)
// as a real form (e.g. via rjsf) instead of asking the user for raw JSON -
// it's already public (GameLauncherPlugin.gameConfigSchema, exposed by match-
// agent's own /v1/game-launcher/available route), just not previously carried
// across this bridge. Left as `unknown` here rather than ajv's AnySchema,
// matching how match-agent-client's own GameLauncherSettingsForm already treats
// localConfigSchema at this same kind of boundary - a consumer narrows it
// (e.g. an RJSFSchema type guard) at render time instead.
export type GetInstalledGameLauncherPluginsResponse = Array<{ id: string, version: string, gameConfigSchema: unknown }>;

// getIdentity() - never includes the private key, only what's safe for a
// matchmaker to see. playerCount reflects the host's own local player-slot
// count (Join Settings), not anything the guest can set.
export type GetIdentityResponse = { publicKey: string, machineId: string, playerCount: number };

// requestSelection(rosterLockConfig, numPlayers, pluginName) - host opens the
// Selection lightbox for exactly `numPlayers` local player slots and resolves
// with the built selection once confirmed. Unlike the other calls, the
// selection *content* does cross back to the guest here - it isn't secret,
// only the private key is. pluginName is which installed game-launcher
// plugin the room is using - the guest already knows this (it's the same
// value passed to updateGameLauncherSettings/validateGameConfig), and the
// Selection lightbox needs it to ask that specific plugin for live piece
// previews (see GameLauncherPlugin["getPreview"]).
export type RequestSelectionRequest = { rosterLockConfig: RosterLockV1Config, numPlayers: number, pluginName: string };
export type RequestSelectionResponse = Record<number, UserSelection>;

// updateGameLauncherSettings(pluginName, gameConfig) - room-shared settings a
// game launcher needs before it can start (e.g. ikemen-go's teamMode). The
// host holds onto this and folds it into the eventual
// /v1/game-launcher/:pluginName/start call it makes later, since the host
// (not the guest) is the one that ends up calling that route.
export type UpdateGameLauncherSettingsRequest = { pluginName: string, gameConfig: unknown };
export type UpdateGameLauncherSettingsResponse = {};

// validateGameConfig(pluginName, gameConfig, rosterConfig) - asks the host to run the installed
// plugin's own GameLauncherPlugin.validateGameConfig (if it has one) against a proposed
// gameConfig/rosterConfig pairing, before a room is created - e.g. catching a teamMode override
// that's incompatible with the roster's selection config. problems is empty both when the plugin
// has no such hook and when it found nothing wrong - a matchmaker UI doesn't need to tell those
// apart, only whether it's safe to proceed.
export type ValidateGameConfigRequest = { pluginName: string, gameConfig: unknown, rosterConfig: RosterLockV1Config };
export type ValidateGameConfigResponse = { problems: Array<string> };

// initiateRelay(...) - fire-and-forget event, not a request. Host merges
// this with whatever it already has from
// requestSelection/updateGameLauncherSettings and runs its own
// download/start-game flow, reporting progress back with matchStatus
// events (the iframe stays loaded throughout).
export type InitiateRelayEvent = {
  // The relay-server machine identity to use for this match, when the
  // matchmaker minted one (e.g. the website matchmaker registers each player
  // in the relay room by account id with a fresh per-match keypair). Omitted
  // means "use the host's own identity" (getIdentity), as titled-room does.
  // Whichever is used is also the PlayerId a trustedResult names.
  machine?: { machineId: string, keys: { publicKey: string, privateKey: string } },
  relay: { url: string, roomId: string },
  rosterConfig: RosterLockV1Config,
  gameLauncherPlugin: string,
  isHost: boolean,
  // A direct-tcp game launcher's rendezvous coordinator (see
  // plugins/game-launcher/shared/direct-ip-coordinator and
  // docs/v2/ikemen-go/game-coordinator.md) - null for game launchers that
  // don't use one (a matchmaker resolves this the same way it resolves
  // `relay`, e.g. titled-room's /room/start response).
  //
  // { url } is a negotiating coordinator (the website's
  // direct-ip-game-coordinator): isHost is then only a preference, and the
  // coordinator decides who actually hosts.
  coordinator: { host: string, port: number } | { url: string } | null,
};

// ensureLatestGameLauncherBinary(pluginName) - host brings the plugin's game
// executable up to the latest upstream release (GameLauncherPlugin
// getSupportedVersion/getBinary) before a room is created or joined, so
// players in a room start on the same build without updating by hand.
// Staying on latest risks a broken release, but mismatched versions across
// players are the more common failure. `updated` is true when a new build
// was downloaded (a matchmaker can tell the room); `error` means the check or
// download failed and the existing executable is kept. Rejects only when
// there's no executable at all to fall back to.
export type EnsureLatestGameLauncherBinaryRequest = { pluginName: string };
export type EnsureLatestGameLauncherBinaryResponse = {
  version: { title: string, id: string } | null,
  updated: boolean,
  error?: string,
};

// checkGameLauncherBinary(pluginName) - the configured executable's version
// and the latest upstream release, without downloading anything. For a
// matchmaker that's already in a room: updating mid-room can outlast a
// ready timeout and split the room across versions, so it only tells the
// player. latest is null (with error) when the check couldn't be made.
export type CheckGameLauncherBinaryRequest = { pluginName: string };
export type CheckGameLauncherBinaryResponse = {
  current: { title: string, id: string } | null,
  latest: { title: string, id: string } | null,
  error?: string,
};

// matchStatus - host -> guest event, sent as the match started by
// initiateRelay moves along. relayRoomId identifies which match, since a
// matchmaker may run several in a row. "error" carries a message and means
// the host gave up on this match.
export type MatchStatusEvent = {
  relayRoomId: string,
  status: "downloading" | "starting" | "playing" | "ended" | "error",
  error?: string,
  // Set when the error was the players' machines failing to connect, with
  // where it broke: "webrtc" is a player network problem (WebRTC couldn't get
  // through), "coordinator"/"pairing" are service problems.
  connectionFailure?: { stage: "coordinator" | "pairing" | "webrtc" },
};

// getNetworkReport() - what this machine's network allows for direct-TCP
// games, as the host checked it before opening the matchmaker (a player who
// can do neither never gets this far). canHost: other players can reach its
// game port. canUseWebRTC: UDP to STUN works, so a peer-to-peer tunnel can be
// attempted - symmetricNat true means it will fail against another symmetric
// NAT. null when no check has run.
export type NetworkReport = {
  publicIp: string | null,
  canHost: boolean,
  canUseWebRTC: boolean,
  udpReachable: boolean,
  symmetricNat: boolean | null,
  checkedAt: number,
  // The network-check coordinator's signed TCP result ({ payload, signature })
  // - what a matchmaker should verify rather than believe canHost. null when
  // the coordinator doesn't sign.
  tcpProof: { payload: Record<string, unknown>, signature: string } | null,
};
export type GetNetworkReportResponse = NetworkReport | null;

// trustedResult - host -> guest event: the result the game-launcher plugin
// itself read from the game (GameLauncherPlugin startGame's gameEnded), so
// the matchmaker can report it without asking the player. A matchmaker that
// doesn't want it just doesn't listen. `result` is the game's own
// GameEndedResult ({ kind, value }) - a matchmaker knows which game it runs,
// so it knows how to read it; player ids in it are relay machine ids (see
// InitiateRelayEvent["machine"]). Only sent when the plugin could determine
// a result - a crash or early quit sends none, so a matchmaker still needs a
// manual fallback.
export type TrustedResultEvent = {
  relayRoomId: string,
  result: GameEndedResult,
};

// Bridge message/event path names, so both sides reference the same literal
// strings instead of hand-typing them.
export const MATCHMAKER_BRIDGE_PATHS = {
  installGameLauncherPlugin: "installGameLauncherPlugin",
  getInstalledGameLauncherPlugins: "getInstalledGameLauncherPlugins",
  getIdentity: "getIdentity",
  requestSelection: "requestSelection",
  updateGameLauncherSettings: "updateGameLauncherSettings",
  validateGameConfig: "validateGameConfig",
  ensureLatestGameLauncherBinary: "ensureLatestGameLauncherBinary",
  checkGameLauncherBinary: "checkGameLauncherBinary",
  getNetworkReport: "getNetworkReport",
  initiateRelay: "initiateRelay",
  matchStatus: "matchStatus",
  trustedResult: "trustedResult",
  ready: "ready",
} as const;
