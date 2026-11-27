import { AvailableGameLauncher } from "../api/matchAgent";

const PLATFORM_NAMES: Record<string, string> = { win32: "Windows", linux: "Linux", darwin: "macOS" };
const ARCH_NAMES: Record<string, string> = { x64: "x64", arm64: "Apple Silicon / ARM64", ia32: "32-bit" };

function describePlatform({ platform, arch }: { platform: string, arch: string }): string {
  if (platform === "darwin" && arch === "arm64") return "macOS (Apple Silicon)";
  if (platform === "darwin" && arch === "x64") return "macOS (Intel)";
  return `${PLATFORM_NAMES[platform] ?? platform} ${ARCH_NAMES[arch] ?? arch}`;
}

// Which machines a game launcher runs on (publicInfo.supportedPlatforms),
// and - when it's not one of them - why this machine can't run it (the
// plugin's own canSupport answer, checked by match-agent).
export function MachineSupport({ launcher }: { launcher: AvailableGameLauncher }) {
  const platforms = launcher.publicInfo.supportedPlatforms ?? [];
  return (
    <div className="machine-support">
      {platforms.length > 0 && <p>Runs on: {platforms.map(describePlatform).join(", ")}</p>}
      {launcher.support && !launcher.support.supported && (
        <p className="error">Not supported on this computer: {launcher.support.reason}</p>
      )}
    </div>
  );
}
