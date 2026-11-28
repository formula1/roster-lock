// Room Creation
export type RoomConfig = {
  matchmakerId: string;
  // The game coordinator this room's matchmaker delegates to. The relay
  // doesn't register coordinators itself: a registered (trusted) matchmaker
  // vouches for them by naming them here, inside its signed create-room
  // request. `false` is an explicit, deliberate "this room has no game
  // coordinator" choice (e.g. a fully-internal connection mode) - kept
  // required rather than optional so a matchmaker can't omit it by accident
  // and have that silently treated as an opt-out.
  coordinator: RoomCoordinator | false;
  roomId: string;
  rosterConfigHash: string;
  machines: RoomMachine[];
}

export type RoomCoordinator = {
  successWebhookUrl: string;
  // Optional: a coordinator that doesn't care about failed rooms leaves it out.
  failureWebhookUrl?: string;
  // Shared between the matchmaker and its coordinator (they can be the same
  // service). The relay HMAC-signs every webhook body with it (the
  // X-Signature header) and never echoes it back - it isn't in the webhook
  // body or anything a machine can read. Since only the matchmaker and the
  // coordinator know it, a valid signature tells the coordinator the room
  // came from a matchmaker it trusts, not just from this relay.
  webhookSecret: string;
}

// What the relay POSTs to a RoomCoordinator's webhooks - the room's config,
// minus the coordinator itself (so the webhookSecret never goes over the wire
// to anyone but the relay).
export type RoomWebhookPayload = Omit<RoomConfig, "coordinator"> & {
  timestamp: number;
};
export type RoomFailureWebhookPayload = RoomWebhookPayload & {
  failedReason: string;
  failedMachine: string;
};

export type RoomMachine = {
  machineId: string;
  publicKey: string;
  displayName: string;
  // How many local players this machine is bringing to the room, declared to
  // the matchmaker at queue time - match-agent validates each machine's
  // submitted selections against this count.
  playerCount: number;
}
