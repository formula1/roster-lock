// The client half of the direct-IP coordinator (../server): connects two or
// more players' machines for a direct-TCP game. See
// @roster-lock/direct-ip-coordinator-types for the protocol.
//
// For a game launcher:
//   supportedConnectionModes: { [DIRECT_IP_COORDINATOR]: directIpConnectionMode }
//     - the mode, with its per-machine settings (hostPort, hostPreference)
//   connectDirectIp(connectionConfig, args) - in startGame: the coordinator
//     decides who hosts and how everyone else reaches them (localhost, LAN,
//     internet, or a WebRTC tunnel), and this resolves with this machine's
//     role: host (listen on `port`) or client (dial `hostIp`:`port`). Call
//     its close() once the game exits.
//
// directIpConnectionMode.testConnection is the network check: can this
// machine be reached on its hosting port (signed by the coordinator), and
// what its NAT looks like - a NetworkReport. match-agent runs it when a
// matchmaker asks (the testConnection bridge request) and hands the report
// back untouched; checkNetwork is the same check without the mode around it.
//
// Connecting the players fails with ConnectionFailedError (@roster-lock/types,
// checked with its isConnectionFailedError), error.stage one of
// ConnectionFailureStage: "coordinator", "pairing" or "webrtc".
//
// negotiateDirectConnection is connectDirectIp without a game launcher
// around it. Option and result types: Parameters<typeof fn>[0] and
// Awaited<ReturnType<typeof fn>>.
export { DIRECT_IP_COORDINATOR, directIpConnectionMode, connectDirectIp } from "./connectionMode";
export { negotiateDirectConnection } from "./negotiate";
export { checkNetwork } from "./networkCheck";
export type { NetworkReport, TcpProof } from "./networkCheck";
export type { ConnectionFailureStage } from "./errors";
