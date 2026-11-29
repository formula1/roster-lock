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
  // This room's webhook key: HMAC(api key, this room's scope) - see
  // @roster-lock/room-utils ROOM_WEBHOOK_KEY. The matchmaker and its coordinator
  // (they can be the same service) share a long-lived api key the relay
  // never sees; the relay only gets this per-room key, HMAC-signs every
  // webhook body with it (the X-Signature header), and never echoes it back.
  // The coordinator re-derives it from the webhook body, so a valid
  // signature tells it the room came from a matchmaker it trusts - and a
  // leaked key can't sign any other room's webhooks.
  webhookKey: string;
  // The per-room nonce webhookKey was derived with - sent back in every
  // webhook body so the coordinator can re-derive the key.
  webhookKeyNonce: string;
}

// What the relay POSTs to a RoomCoordinator's webhooks - the room's config,
// minus the coordinator itself (so the webhookKey never goes over the wire
// to anyone but the relay), plus the nonce to re-derive that key with.
export type RoomWebhookPayload = Omit<RoomConfig, "coordinator"> & {
  webhookKeyNonce: string;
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
