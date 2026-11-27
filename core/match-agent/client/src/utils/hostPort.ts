import { getGameLauncherSettings, listAvailableGameLaunchers } from "../api/matchAgent";
import { DEFAULT_HOST_PORT, DIRECT_IP_COORDINATOR } from "../constants";

// The port this machine hosts direct-IP games on - what the network check
// probes and what a player forwards: its saved direct-IP hostPort (or that
// mode's default) for the first installed game launcher that connects
// through the direct-IP coordinator. A machine whose launchers use different
// hosting ports is only checked on that first one's.
export async function directIpHostPort(matchAgentUrl: string, authCode: string): Promise<number> {
  const launchers = await listAvailableGameLaunchers(matchAgentUrl, authCode);
  for (const launcher of launchers) {
    const mode = launcher.supportedConnectionModes?.[DIRECT_IP_COORDINATOR];
    if (!mode) continue;
    const settings = await getGameLauncherSettings(matchAgentUrl, authCode, launcher.pluginName);
    const port = (settings.connectionArgs?.[DIRECT_IP_COORDINATOR] as { hostPort?: unknown } | undefined)?.hostPort
      ?? (mode.defaultArgs as { hostPort?: unknown } | undefined)?.hostPort;
    if (Number.isInteger(port)) return port as number;
  }
  return DEFAULT_HOST_PORT;
}
