import { existsSync } from "node:fs";
import { join } from "node:path";
import type { PlatformTarget } from "@roster-lock/types";

// binaryLocation is a folder holding an Ikemen GO install - how it's laid out
// inside is this plugin's own business, not something roster-lock prescribes
// (see docs/v2/binary-location.md). It's the root of an official release:
// data/, external/, font/ etc. sit there, and so does the executable on
// Windows and Linux. On macOS (v1.0.0 on) the executable is inside the
// release's .app bundle - but the install root, not the bundle, is still
// where Ikemen has to run from (see its own Contents/MacOS/bundle_run.sh,
// which cds to the .app's parent).
const MAC_APP = join("I.K.E.M.E.N-Go.app", "Contents", "MacOS");

// Where the executable may be, most likely first. macOS: v1.0.0's bundle
// only has an Apple Silicon build (Ikemen_GO_MacOSARM); older releases
// (v0.98.x) put an Intel build (Ikemen_GO_MacOS) flat at the root, which is
// all an Intel Mac can run.
function executableCandidates(target: PlatformTarget): Array<string> | null {
  switch(target.platform){
    case "win32": return ["Ikemen_GO.exe"];
    case "linux": return ["Ikemen_GO_Linux"];
    case "darwin": return target.arch === "arm64"
      ? [join(MAC_APP, "Ikemen_GO_MacOSARM"), join(MAC_APP, "Ikemen_GO_MacOS"), "Ikemen_GO_MacOSARM", "Ikemen_GO_MacOS"]
      : [join(MAC_APP, "Ikemen_GO_MacOS"), "Ikemen_GO_MacOS"];
    default: return null;
  }
}

// The executable for `target` inside binaryLocation: the first candidate
// that exists, or (when none does) the most likely one, so an error names a
// real expected path.
export function resolveIkemenBinary(binaryLocation: string, target: PlatformTarget): string {
  const candidates = executableCandidates(target);
  if(!candidates){
    throw new Error(`ikemen-go: no known Ikemen GO build for platform "${target.platform}"`);
  }
  const paths = candidates.map((candidate) => join(binaryLocation, candidate));
  return paths.find((path) => existsSync(path)) ?? paths[0];
}
