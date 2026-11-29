import { describe, it, expect } from "vitest";
import { SIGNATURE, SymmetricSignatureKey } from "../src";

describe("SIGNATURE.SYMMETRIC key format", () => {
  it("accepts generated keys and upper-case hex", async () => {
    const key = SIGNATURE.SYMMETRIC.generateKey();
    expect(SIGNATURE.SYMMETRIC.isKey(key)).toBe(true);
    const sig = await SIGNATURE.SYMMETRIC.createSignature(key, "m");
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
    const upper = key.toUpperCase() as SymmetricSignatureKey;
    expect(await SIGNATURE.SYMMETRIC.createSignature(upper, "m")).toBe(sig);
  });

  it("rejects keys that aren't 32-byte hex instead of signing with them", async () => {
    const key = SIGNATURE.SYMMETRIC.generateKey();
    for(const bad of ["", "my-secret-password", key.slice(0, 63), key + "0", "g".repeat(64)]){
      expect(SIGNATURE.SYMMETRIC.isKey(bad)).toBe(false);
      await expect(SIGNATURE.SYMMETRIC.createSignature(bad as SymmetricSignatureKey, "m")).rejects.toThrow(/64 hex/);
      await expect(SIGNATURE.SYMMETRIC.verifySignature(bad as SymmetricSignatureKey, "m", "00")).rejects.toThrow(/64 hex/);
    }
  });
});
