import { describe, it, expect } from "vitest";
import { SIGNATURE_SYMMETRIC, canonicalJSONStringify } from "@roster-lock/utils";
import { ROOM_WEBHOOK_KEY } from "../src";

const API_KEY = SIGNATURE_SYMMETRIC.generateKey();
const MACHINES = [
  { machineId: "b", publicKey: "pk-b", displayName: "B", playerCount: 1 },
  { machineId: "a", publicKey: "pk-a", displayName: "A", playerCount: 1 },
];

async function relaySignedBody(roomKey: Parameters<typeof SIGNATURE_SYMMETRIC.createSignature>[0], body: object){
  return SIGNATURE_SYMMETRIC.createSignature(roomKey, canonicalJSONStringify(body));
}

describe("ROOM_WEBHOOK_KEY", () => {
  it("derives a valid 32-byte hex key that doesn't contain the api key", async () => {
    const key = await ROOM_WEBHOOK_KEY.derive(API_KEY, { nonce: "n1", rosterConfigHash: "h1", machines: MACHINES });
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toBe(API_KEY);
  });

  it("doesn't depend on machine order or extra machine fields", async () => {
    const a = await ROOM_WEBHOOK_KEY.derive(API_KEY, { nonce: "n1", rosterConfigHash: "h1", machines: MACHINES });
    const b = await ROOM_WEBHOOK_KEY.derive(API_KEY, {
      nonce: "n1", rosterConfigHash: "h1",
      machines: [...MACHINES].reverse().map(({ machineId, publicKey }) => ({ machineId, publicKey })),
    });
    expect(a).toBe(b);
  });

  it("gives a different key per nonce, roster and machine set", async () => {
    const base = { nonce: "n1", rosterConfigHash: "h1", machines: MACHINES };
    const keys = await Promise.all([
      ROOM_WEBHOOK_KEY.derive(API_KEY, base),
      ROOM_WEBHOOK_KEY.derive(API_KEY, { ...base, nonce: "n2" }),
      ROOM_WEBHOOK_KEY.derive(API_KEY, { ...base, rosterConfigHash: "h2" }),
      ROOM_WEBHOOK_KEY.derive(API_KEY, { ...base, machines: [{ machineId: "a", publicKey: "pk-other" }] }),
    ]);
    expect(new Set(keys).size).toBe(4);
  });

  it("verifies a webhook signed with the room's key", async () => {
    const nonce = ROOM_WEBHOOK_KEY.generateNonce();
    const roomKey = await ROOM_WEBHOOK_KEY.derive(API_KEY, { nonce, rosterConfigHash: "h1", machines: MACHINES });
    const body = { roomId: "r1", webhookKeyNonce: nonce, rosterConfigHash: "h1", machines: MACHINES, timestamp: 1 };
    const signature = await relaySignedBody(roomKey, body);
    expect(await ROOM_WEBHOOK_KEY.verifyWebhook(API_KEY, body, signature)).toBe(true);
  });

  it("rejects one room's key used to sign a different room's webhook", async () => {
    const roomKey = await ROOM_WEBHOOK_KEY.derive(API_KEY, { nonce: "n1", rosterConfigHash: "h1", machines: MACHINES });
    const otherRoom = {
      roomId: "r2", webhookKeyNonce: "n2", rosterConfigHash: "h1", machines: MACHINES, timestamp: 1,
    };
    const signature = await relaySignedBody(roomKey, otherRoom);
    expect(await ROOM_WEBHOOK_KEY.verifyWebhook(API_KEY, otherRoom, signature)).toBe(false);
  });

  it("rejects a webhook signed under a different api key", async () => {
    const otherApiKey = SIGNATURE_SYMMETRIC.generateKey();
    const roomKey = await ROOM_WEBHOOK_KEY.derive(otherApiKey, { nonce: "n1", rosterConfigHash: "h1", machines: MACHINES });
    const body = { roomId: "r1", webhookKeyNonce: "n1", rosterConfigHash: "h1", machines: MACHINES, timestamp: 1 };
    expect(await ROOM_WEBHOOK_KEY.verifyWebhook(API_KEY, body, await relaySignedBody(roomKey, body))).toBe(false);
  });

  it("rejects an api key that isn't 32-byte hex", async () => {
    const scope = { nonce: "n1", rosterConfigHash: "h1", machines: MACHINES };
    for(const bad of ["", "abc", API_KEY.slice(0, 62), API_KEY + "00", "z".repeat(64)]){
      await expect(ROOM_WEBHOOK_KEY.derive(bad as typeof API_KEY, scope)).rejects.toThrow(/apiKey/);
    }
    const body = { roomId: "r1", webhookKeyNonce: "n1", rosterConfigHash: "h1", machines: MACHINES, timestamp: 1 };
    await expect(ROOM_WEBHOOK_KEY.verifyWebhook("abc" as typeof API_KEY, body, "00")).rejects.toThrow(/apiKey/);
  });
});
