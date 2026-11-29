import { describe, it, expect, vi } from "vitest";
import { SIGNATURE, SymmetricSignatureKey, strToBuffer, uint8ArrayToHex } from "../src";

const asKey = (s: string) => s as SymmetricSignatureKey;

describe("SIGNATURE.SYMMETRIC keys", () => {
  it("hex-decodes a 64-hex key, in either case", async () => {
    const key = SIGNATURE.SYMMETRIC.generateKey();
    expect(SIGNATURE.SYMMETRIC.isKey(key)).toBe(true);
    const sig = await SIGNATURE.SYMMETRIC.createSignature(key, "m");
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
    expect(await SIGNATURE.SYMMETRIC.createSignature(asKey(key.toUpperCase()), "m")).toBe(sig);
  });

  it("uses any other non-empty string as its UTF-8 bytes", async () => {
    const devKey = asKey("not so secret");
    const sig = await SIGNATURE.SYMMETRIC.createSignature(devKey, "m");
    expect(await SIGNATURE.SYMMETRIC.verifySignature(devKey, "m", sig)).toBe(true);
    expect(await SIGNATURE.SYMMETRIC.verifySignature(asKey("not so secret!"), "m", sig)).toBe(false);
    // Not the old hex-decode-garbage behaviour: two different non-hex strings
    // of the same length must not collapse to the same key.
    expect(await SIGNATURE.SYMMETRIC.createSignature(asKey("zzzz"), "m"))
      .not.toBe(await SIGNATURE.SYMMETRIC.createSignature(asKey("yyyy"), "m"));
    // Hex that isn't 64 chars is a string key too, not a short hex key.
    const shortHex = uint8ArrayToHex(strToBuffer("ab"));
    expect(await SIGNATURE.SYMMETRIC.createSignature(asKey(shortHex), "m"))
      .not.toBe(await SIGNATURE.SYMMETRIC.createSignature(asKey("ab"), "m"));
  });

  it("refuses an empty key", async () => {
    await expect(SIGNATURE.SYMMETRIC.createSignature(asKey(""), "m")).rejects.toThrow(/empty/);
  });
});

describe("SIGNATURE.SYMMETRIC.checkKey", () => {
  it("passes a 64-hex key through silently", () => {
    const warn = vi.fn();
    const key = SIGNATURE.SYMMETRIC.generateKey();
    expect(SIGNATURE.SYMMETRIC.checkKey(key, { name: "K1", production: true, warn })).toBe(key);
    expect(SIGNATURE.SYMMETRIC.checkKey(key, { name: "K1", production: false, warn })).toBe(key);
    expect(warn).not.toHaveBeenCalled();
  });

  it("throws on a non-hex key in production", () => {
    expect(() => SIGNATURE.SYMMETRIC.checkKey("not so secret", { name: "K2", production: true }))
      .toThrow(/K2 should be a 32-byte hex string/);
  });

  it("warns once per name outside production and returns the key", () => {
    const warn = vi.fn();
    expect(SIGNATURE.SYMMETRIC.checkKey("not so secret", { name: "K3", production: false, warn }))
      .toBe("not so secret");
    SIGNATURE.SYMMETRIC.checkKey("not so secret", { name: "K3", production: false, warn });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/K3 .*isn't production/);
  });

  it("throws on a missing key regardless of environment", () => {
    for(const production of [true, false]){
      expect(() => SIGNATURE.SYMMETRIC.checkKey(undefined, { name: "K4", production })).toThrow(/Missing K4/);
      expect(() => SIGNATURE.SYMMETRIC.checkKey("", { name: "K4", production })).toThrow(/Missing K4/);
    }
  });
});
