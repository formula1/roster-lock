import type { PlatformTarget, SupportCheck } from "@roster-lock/types";

// What Ikemen GO's current release (v1.0.0) ships 64-bit builds for, checked
// against the release itself: one zip per platform, and macOS's .app holds a
// thin arm64 binary - nothing for Intel. No 32-bit builds: the Go toolchain
// build Ikemen ships from doesn't produce them. Shown to players as-is
// (publicInfo.supportedPlatforms) and what canSupport checks against.
export const IKEMEN_PLATFORMS: Array<PlatformTarget> = [
  { platform: "win32", arch: "x64" },
  { platform: "linux", arch: "x64" },
  { platform: "darwin", arch: "arm64" },
];

const PLATFORM_NAMES: Partial<Record<PlatformTarget["platform"], string>> = {
  win32: "Windows", linux: "Linux", darwin: "macOS",
};

function describe(target: PlatformTarget): string {
  return `${PLATFORM_NAMES[target.platform] ?? target.platform} ${target.arch}`;
}

export async function canSupport(target: PlatformTarget): Promise<SupportCheck> {
  if(IKEMEN_PLATFORMS.some((p) => p.platform === target.platform && p.arch === target.arch)){
    return { supported: true };
  }
  if(target.platform === "darwin"){
    return {
      supported: false,
      reason: "Ikemen GO's current release only has an Apple Silicon build for macOS - Intel Macs can't run it.",
    };
  }
  return {
    supported: false,
    reason: `Ikemen GO has no build for ${describe(target)} - it runs on ${IKEMEN_PLATFORMS.map(describe).join(", ")}.`,
  };
}
