import {
  SymmetricSignatureKey, canonicalJSONStringify, uint8ArrayToHex, assertSymmetricSignatureKey,
  createSymmetricMessageSignature, verifySymmetricMessageSignature,
} from "@roster-lock/utils";

// A matchmaker and the game coordinator it delegates to share one long-lived
// api key. The relay server signs the coordinator's webhooks, but it never
// gets that api key: for each room the matchmaker hands the relay a key
// derived from it - HMAC(apiKey, this room's scope) - and the coordinator
// re-derives the same key from the webhook body to check the relay's
// signature. HMAC output is 32 bytes, so the derived key is itself a valid
// SymmetricSignatureKey.
//
// What that buys: the relay (or anything that reads its storage) only ever
// holds per-room keys. One that leaks can only sign webhooks for that exact
// room - its nonce, roster config and machines - not forge another room, and
// the api key itself can't be recovered from it.
export type RoomWebhookKeyScope = {
  // Fresh per room (generateNonce), so two rooms with the same roster and
  // machines still get different keys.
  nonce: string;
  rosterConfigHash: string;
  machines: Array<{ machineId: string; publicKey: string }>;
};

export const ROOM_WEBHOOK_KEY = {
  generateNonce: generateRoomWebhookKeyNonce,
  derive: deriveRoomWebhookKey,
  verifyWebhook: verifyRoomWebhook,
};

export function generateRoomWebhookKeyNonce(): string {
  return uint8ArrayToHex(crypto.getRandomValues(new Uint8Array(16)));
}

export async function deriveRoomWebhookKey(
  apiKey: SymmetricSignatureKey, scope: RoomWebhookKeyScope,
): Promise<SymmetricSignatureKey> {
  // Both derive (matchmaker) and verifyWebhook (coordinator) land here. A
  // malformed api key would still yield a well-formed 64-hex room key, so the
  // relay would accept it and the mismatch would only surface as webhooks
  // failing verification - fail loudly here instead.
  assertSymmetricSignatureKey(apiKey, "apiKey");
  const machines = scope.machines
    .map(({ machineId, publicKey }) => ({ machineId, publicKey }))
    .sort((a, b) => (a.machineId < b.machineId ? -1 : a.machineId > b.machineId ? 1 : 0));
  const message = canonicalJSONStringify({
    service: "room-webhook-key",
    nonce: scope.nonce,
    rosterConfigHash: scope.rosterConfigHash,
    machines,
  });
  return await createSymmetricMessageSignature(apiKey, message) as SymmetricSignatureKey;
}

// Coordinator side: `body` is the webhook's parsed JSON body (already
// shape-checked by the caller). Re-derives the room's key from it and checks
// the relay's X-Signature over the canonical body.
export async function verifyRoomWebhook(
  apiKey: SymmetricSignatureKey,
  body: { webhookKeyNonce: string; rosterConfigHash: string; machines: RoomWebhookKeyScope["machines"] },
  signature: string,
): Promise<boolean> {
  const roomKey = await deriveRoomWebhookKey(apiKey, {
    nonce: body.webhookKeyNonce,
    rosterConfigHash: body.rosterConfigHash,
    machines: body.machines,
  });
  return verifySymmetricMessageSignature(roomKey, canonicalJSONStringify(body), signature);
}
