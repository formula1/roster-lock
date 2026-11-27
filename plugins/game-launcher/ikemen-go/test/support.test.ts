import { describe, it, expect } from "vitest";
import { canSupport, IKEMEN_PLATFORMS } from "../src/support";

describe("canSupport", () => {
  it("supports every platform Ikemen GO's release has a build for", async () => {
    for (const target of IKEMEN_PLATFORMS) expect(await canSupport(target)).toEqual({ supported: true });
  });

  it("explains that Intel Macs have no build", async () => {
    expect(await canSupport({ platform: "darwin", arch: "x64" }))
      .toEqual({ supported: false, reason: expect.stringMatching(/Apple Silicon.*Intel/) });
  });

  it("names the machines it does run on for anything else", async () => {
    const check = await canSupport({ platform: "linux", arch: "arm64" });
    expect(check).toEqual({ supported: false, reason: expect.stringContaining("Linux arm64") });
    expect(check.supported === false && check.reason).toContain("Windows x64, Linux x64, macOS arm64");
  });
});
