import { describe, it, expect, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveIkemenBinary } from "../src/binaryLocation";

const MAC_APP = join("I.K.E.M.E.N-Go.app", "Contents", "MacOS");

describe("resolveIkemenBinary", () => {
  const roots: Array<string> = [];
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

  // An install root holding just these files.
  function install(files: Array<string>): string {
    const root = mkdtempSync(join(tmpdir(), "ikemen-install-"));
    roots.push(root);
    for (const file of files) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), "");
    }
    return root;
  }

  it("finds the executable at the root on Windows and Linux", () => {
    const root = install(["Ikemen_GO.exe", "Ikemen_GO_Linux"]);
    expect(resolveIkemenBinary(root, { platform: "win32", arch: "x64" })).toBe(join(root, "Ikemen_GO.exe"));
    expect(resolveIkemenBinary(root, { platform: "linux", arch: "x64" })).toBe(join(root, "Ikemen_GO_Linux"));
  });

  it("finds v1.0.0's Apple Silicon build inside the .app bundle", () => {
    const root = install([join(MAC_APP, "Ikemen_GO_MacOSARM")]);
    expect(resolveIkemenBinary(root, { platform: "darwin", arch: "arm64" }))
      .toBe(join(root, MAC_APP, "Ikemen_GO_MacOSARM"));
  });

  it("falls back to an older release's flat Ikemen_GO_MacOS", () => {
    const root = install(["Ikemen_GO_MacOS"]);
    expect(resolveIkemenBinary(root, { platform: "darwin", arch: "arm64" })).toBe(join(root, "Ikemen_GO_MacOS"));
    expect(resolveIkemenBinary(root, { platform: "darwin", arch: "x64" })).toBe(join(root, "Ikemen_GO_MacOS"));
  });

  it("never hands an Intel Mac the Apple Silicon build", () => {
    const root = install([join(MAC_APP, "Ikemen_GO_MacOSARM")]);
    expect(resolveIkemenBinary(root, { platform: "darwin", arch: "x64" })).not.toContain("MacOSARM");
  });

  it("names the most likely path when nothing is installed yet", () => {
    const root = install([]);
    expect(resolveIkemenBinary(root, { platform: "darwin", arch: "arm64" }))
      .toBe(join(root, MAC_APP, "Ikemen_GO_MacOSARM"));
  });

  it("throws for a platform Ikemen GO has no build for", () => {
    expect(() => resolveIkemenBinary("/opt/ikemen", { platform: "aix", arch: "ppc64" })).toThrow(/no known Ikemen GO build/);
  });
});
